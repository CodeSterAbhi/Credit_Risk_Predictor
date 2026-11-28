const $ = (s) => document.querySelector(s);

const NICE = { DEBTCONSOLIDATION: 'Debt consolidation', HOMEIMPROVEMENT: 'Home improvement', Y: 'Yes', N: 'No' };
const nice = (v) => NICE[v] || (v.length > 1 ? v[0] + v.slice(1).toLowerCase() : v);

// one place to describe every input; the form is built from this list
const FIELDS = [
  { name: 'person_age', label: 'Age (years)', min: 18, max: 100, step: 1, value: 28 },
  { name: 'person_income', label: 'Annual income ($)', min: 1, step: 'any', value: 55000 },
  { name: 'person_home_ownership', label: 'Home ownership', options: ['RENT', 'OWN', 'MORTGAGE', 'OTHER'] },
  { name: 'person_emp_length', label: 'Employment length (years)', min: 0, max: 60, step: 'any', value: 5 },
  { name: 'loan_intent', label: 'Loan purpose', options: ['EDUCATION', 'PERSONAL', 'MEDICAL', 'VENTURE', 'HOMEIMPROVEMENT', 'DEBTCONSOLIDATION'] },
  { name: 'loan_grade', label: 'Loan grade', options: ['A', 'B', 'C', 'D', 'E', 'F', 'G'], value: 'B' },
  { name: 'loan_amnt', label: 'Loan amount ($)', min: 500, max: 35000, step: 'any', value: 5000 },
  { name: 'loan_int_rate', label: 'Interest rate (%)', min: 5, max: 24, step: 'any', value: 12.5 },
  { name: 'cb_person_default_on_file', label: 'Defaulted before?', options: ['N', 'Y'] },
  { name: 'cb_person_cred_hist_length', label: 'Credit history (years)', min: 2, max: 50, step: 1, value: 5 },
];
const LABELS = Object.fromEntries(FIELDS.map((f) => [f.name, f.label.replace(/ \(.*\)/, '')]));
LABELS.loan_percent_income = 'Loan as % of income';
const YEARS = new Set(['person_age', 'person_emp_length', 'cb_person_cred_hist_length']);

const form = $('#form');
const pct = (loan, income) => Math.round((loan / income) * 100) / 100;

function buildForm() {
  const html = FIELDS.map((f) => {
    const control = f.options
      ? `<select name="${f.name}" id="${f.name}">${f.options.map((o) => `<option value="${o}" ${o === f.value ? 'selected' : ''}>${nice(o)}</option>`).join('')}</select>`
      : `<input type="number" name="${f.name}" id="${f.name}" value="${f.value}" min="${f.min}" ${f.max ? `max="${f.max}"` : ''} step="${f.step}" inputmode="decimal" autocomplete="off" required>`;
    return `<div class="field"><label for="${f.name}">${f.label}</label>${control}</div>`;
  });
  html.push('<div class="field auto"><label>Loan as % of income (auto)</label><output id="pctOut"></output></div>');
  $('#fields').innerHTML = html.join('');
}

function updatePct() {
  const loan = Number(form.loan_amnt.value), income = Number(form.person_income.value);
  $('#pctOut').textContent = income > 0 ? Math.round((loan / income) * 100) + '%' : '-';
}

function fmt(name, v) {
  if (name === 'person_income' || name === 'loan_amnt') return '$' + Number(v).toLocaleString('en-US');
  if (name === 'loan_int_rate') return v + '%';
  if (name === 'loan_percent_income') return Math.round(v * 100) + '%';
  if (YEARS.has(name)) return v + ' yrs';
  return nice(String(v));
}

function countUp(el, to, ms = 1000) {
  const start = performance.now();
  const tick = (now) => {
    const p = Math.min((now - start) / ms, 1);
    el.textContent = (to * (1 - Math.pow(1 - p, 3))).toFixed(1);
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function render(data) {
  const high = data.default_prediction === 1;
  const probPct = data.default_probability * 100;

  $('#placeholder').hidden = true;
  $('#out').hidden = false;

  const verdict = $('#verdict');
  verdict.className = 'verdict ' + (high ? 'high' : 'low');
  verdict.textContent = data.result;
  verdict.style.animation = 'none'; verdict.offsetWidth; verdict.style.animation = '';

  countUp($('#probValue'), probPct);
  $('#thLabel').textContent = `Decision threshold ${(data.threshold * 100).toFixed(0)}%`;

  const fill = $('#fill'), mark = $('#mark');
  fill.className = 'fill ' + (high ? 'high' : '');
  fill.style.width = '0%';
  mark.style.left = '0%';

  const max = Math.max(...data.explanation.map((f) => Math.abs(f.impact)), 0.001);
  $('#factors').innerHTML = data.explanation.map((f, i) => `
    <li style="animation-delay:${0.15 * i + 0.3}s">
      <div class="row"><b>${LABELS[f.feature] || f.feature}</b><span>${fmt(f.feature, f.value)}</span></div>
      <div class="track"><div class="bar ${f.impact > 0 ? 'up' : 'down'}" data-w="${(Math.abs(f.impact) / max) * 50}"></div></div>
    </li>`).join('');

  // two frames later so the CSS transitions actually play
  requestAnimationFrame(() => requestAnimationFrame(() => {
    fill.style.width = probPct + '%';
    mark.style.left = data.threshold * 100 + '%';
    document.querySelectorAll('.bar').forEach((b, i) => {
      b.style.transitionDelay = 0.15 * i + 0.4 + 's';
      b.style.width = b.dataset.w + '%';
    });
  }));
}

function parseError(body) {
  if (!body || !body.detail) return 'Something went wrong on the server. Please try again.';
  if (!Array.isArray(body.detail)) return String(body.detail);
  return body.detail.map((d) => {
    const key = d.loc[d.loc.length - 1];
    const msg = d.msg.replace(/^Value error, /, '');
    return LABELS[key] ? `${LABELS[key]}: ${msg}` : msg;
  }).join(' | ');
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#error'), btn = $('#submit');
  err.hidden = true;
  if (!form.checkValidity()) return form.reportValidity();

  const payload = {};
  FIELDS.forEach((f) => { payload[f.name] = f.options ? form[f.name].value : Number(form[f.name].value); });
  payload.loan_percent_income = pct(payload.loan_amnt, payload.person_income);

  btn.disabled = true; btn.classList.add('loading');
  try {
    const res = await fetch('/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(parseError(body));
    render(body);
  } catch (ex) {
    err.textContent = ex instanceof TypeError ? 'Could not reach the server. Is the API running?' : ex.message;
    err.hidden = false;
  } finally {
    btn.disabled = false; btn.classList.remove('loading');
  }
});

buildForm();
updatePct();
form.addEventListener('input', updatePct);
