from fastapi import FastAPI
from pydantic import BaseModel, Field, ConfigDict, model_validator
from typing import Annotated, Literal
import pandas as pd
import joblib
from contextlib import asynccontextmanager
from fastapi.staticfiles import StaticFiles
import numpy as np
import shap
from fastapi.responses import JSONResponse

ml_model = {}

@asynccontextmanager
async def lifespan(app:FastAPI):

    
    ml_model['model'] = joblib.load('credit_risk_model.pkl')
    ml_model['threshold'] = joblib.load('best_threshold.pkl')

    # tuned pipeline used only for the SHAP explanation
    xgb_pipeline = joblib.load('xgb_pipeline.pkl')

    ml_model['preprocessor']   = xgb_pipeline.named_steps['preprocessor']

    ml_model['explainer']      = shap.TreeExplainer(xgb_pipeline.named_steps['classifier'])

    ml_model['feature_names']  = ml_model['preprocessor'].get_feature_names_out()

    yield
    ml_model.clear()


app = FastAPI(title="Credit Risk Prediction API",
    description=(
        "Predicts the probability that a loan applicant will default, "
        "and explains the top reasons behind the result using SHAP."
    ),
    version="1.0.0",
    lifespan=lifespan,)

class LoanApplication(BaseModel):
    person_age: Annotated[int, Field(ge=18, le=100, description="Applicant age in years", examples=[28])]
    person_income: Annotated[float, Field(gt=0, description="Annual Income", examples=[55000])]
    person_home_ownership: Annotated[Literal['RENT', 'OWN', 'MORTGAGE', 'OTHER'], Field(  description="Home ownership Status")]
    person_emp_length : Annotated[float, Field(ge=0, le=60, description="Employment Length in years", examples=[5])]
    loan_intent: Annotated[Literal['PERSONAL', 'EDUCATION', 'MEDICAL', 'VENTURE', 'HOMEIMPROVEMENT', 'DEBTCONSOLIDATION'], Field(description="Intention of Loan")]
    loan_grade : Annotated[Literal['D', 'B', 'C', 'A', 'E', 'F', 'G'], Field(  description="Grade of Loan")]
    loan_amnt : Annotated[float, Field(ge=500,le=35000, description="Amount of Loan in $", examples=[5000])]
    loan_int_rate : Annotated[float, Field(ge=5, le=24,description="Interest rate", examples=[12.5])]
    loan_percent_income : Annotated[float, Field(  ge=0, le=1, description="Percentage of loan to the person income", examples=[0.09])]
    cb_person_default_on_file : Annotated[Literal['Y', 'N'], Field(  description="Has the person defaulted before? (Y/N)", examples=["N"])]
    cb_person_cred_hist_length : Annotated[int, Field(ge=2, le=50, description="Person Credit card history length", examples=[5])]

    model_config = ConfigDict(
        json_schema_extra={
            "examples": [
                {
                    "person_age": 28,
                    "person_income": 55000,
                    "person_home_ownership": "RENT",
                    "person_emp_length": 5,
                    "loan_intent": "EDUCATION",
                    "loan_grade": "B",
                    "loan_amnt": 5000,
                    "loan_int_rate": 12.5,
                    "loan_percent_income": 0.09,
                    "cb_person_default_on_file": "N",
                    "cb_person_cred_hist_length": 5,
                }
            ]
        }
    )
    

    @model_validator(mode="after")
    def check_fields_together(self):
        if self.person_emp_length > self.person_age - 14:
            raise ValueError("person_emp_length is not possible for this person_age")

        expected = self.loan_amnt / self.person_income
        if abs(self.loan_percent_income - expected) > 0.05:
            raise ValueError(
                f"loan_percent_income should be close to loan_amnt / person_income (about {expected:.2f})"
            )
        return self

class Factor(BaseModel):
    feature: str = Field(description="Name of the input field", examples=["loan_grade"])
    value: str | int | float = Field(description="Value the user entered for this field")
    impact: float = Field(description="Strength of the effect (SHAP value, log-odds scale)")
    direction: Literal["increases risk", "decreases risk"]

class PredictionResponse(BaseModel):
    default_probability: float = Field(description="Calibrated probability of default (0 to 1)")
    default_prediction: Literal[0, 1] = Field(description="1 means likely default, 0 means not")
    threshold: float = Field(description="Cut-off used to turn probability into a decision")
    result: Literal["High Risk", "Low Risk"]
    explanation: list[Factor] = Field(description="Top 5 reasons behind this result")


CAT_COLS = ["person_home_ownership", "loan_intent", "loan_grade", "cb_person_default_on_file"]

def merge_one_hot(shap_row, feature_names):
    out = {}
    for name, val in zip(feature_names, shap_row):
        col = name.split("__", 1)[1]
        for c in CAT_COLS:
            if col.startswith(c + "_"):
                col = c
                break
        out[col] = out.get(col, 0.0) + float(val)
    return out


@app.get("/health", tags=["System"], summary="Health check")
def health():
    return JSONResponse(status_code=200, content={"message":"Success"})


@app.post(
    '/predict', 
    response_model=PredictionResponse,
    tags=["Prediction"],
    summary="Predict default risk and explain why",
)
def predict(data : LoanApplication):
    input_df = pd.DataFrame([data.model_dump()])

    probability = float(ml_model['model'].predict_proba(input_df)[0,1])


    # explanation
    X_t = ml_model['preprocessor'].transform(input_df)
    if hasattr(X_t, "toarray"):
        X_t = X_t.toarray()
    prediction = int(probability > ml_model['threshold'])
    contribs = merge_one_hot(ml_model['explainer'].shap_values(X_t)[0], ml_model['feature_names'])
    top = sorted(contribs.items(), key=lambda kv: abs(kv[1]), reverse=True)[:5]


    return {

        "default_probability": round(probability, 4),
        "default_prediction": prediction,
        "threshold": round(float(ml_model['threshold']), 4),
        "result": "High Risk" if prediction==1 else "Low Risk",

        "explanation": [
            {   
            "feature": name,
            "value": data.model_dump()[name],
            "impact": round(v, 3),
            "direction": "increases risk" if v > 0 else "decreases risk",
            }
        for name, v in top
        ],
    }

app.mount("/", StaticFiles(directory="static", html=True), name="static")