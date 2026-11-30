import http from 'k6/http';
import { check } from 'k6';

const profile = JSON.parse(__ENV.QA_K6_PROFILE);
const target = __ENV.QA_K6_TARGET;
const output = __ENV.QA_K6_OUTPUT;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(target) || !output) throw Error('Use the isolated profile pilot.');

const expected = profile.rate * profile.measureSeconds;
const scenario = (duration, startTime) => ({executor: 'constant-arrival-rate', rate: profile.rate,
  timeUnit: '1s', duration: `${duration}s`, startTime, preAllocatedVUs: profile.vus, gracefulStop: '3s'});

export const options = {
  scenarios: {
    warmup: scenario(profile.warmupSeconds, '0s'),
    measure: scenario(profile.measureSeconds, `${profile.warmupSeconds + 3}s`),
  },
  summaryTrendStats: ['p(95)'],
  thresholds: {
    'http_reqs{scenario:measure}': [`count>=${expected}`],
    'dropped_iterations{scenario:measure}': ['count==0'],
    'checks{scenario:measure}': ['rate==1'],
    'http_req_failed{scenario:measure}': ['rate==0'],
    'http_req_duration{scenario:measure}': [`p(95)<${profile.p95BudgetMs}`],
  },
};

const params = { redirects: 0, timeout: '2s' };

export function setup() {
  const seeded = http.post(target + '/seed', null, params);
  if (seeded.status !== 201) throw Error('Could not seed the pilot account.');
  const id = seeded.json('id');
  const login = http.post(target + '/session', JSON.stringify({id}), params);
  const session = login.cookies.session?.[0]?.value;
  if (login.status !== 200 || !session) {
    http.del(target + '/seed/' + id, null, params);
    throw Error('Could not sign in the pilot account.');
  }
  return {id, session};
}

export default function ({session}) {
  const response = http.get(target + '/api/profile', { ...params, tags: {name: 'profile-read'}, headers: {Cookie: 'session=' + session} });
  let correct = false;
  if (response.status === 200) {
    try { correct = response.json('name') === 'Before'; } catch { /* An invalid payload fails correctness. */ }
  }
  check(response, {'profile payload is correct': () => correct});
}

export function teardown({id}) {
  if (http.del(target + '/seed/' + id, null, params).status !== 200) throw Error('Pilot account cleanup failed.');
}

export function handleSummary(data) {
  const measurements = metric => data.metrics[metric + '{scenario:measure}']?.values ?? {};
  const requests = measurements('http_reqs').count ?? 0;
  const dropped = measurements('dropped_iterations').count ?? 0;
  const correctness = measurements('checks').rate ?? null;
  const httpErrorRate = measurements('http_req_failed').rate ?? null;
  const p95Ms = requests ? (measurements('http_req_duration')['p(95)'] ?? null) : null;
  const reasons = [];
  if (requests < expected || dropped > 0) reasons.push('insufficient-load');
  if (requests && correctness !== 1) reasons.push('wrong-payload');
  if (requests && httpErrorRate !== 0) reasons.push('http-errors');
  if (p95Ms !== null && p95Ms >= profile.p95BudgetMs) reasons.push('latency-budget');
  const outcome = reasons.includes('insufficient-load') ? 'Incomplete' : reasons.length ? 'Failed' : 'Passed';
  return { [output]: JSON.stringify({outcome, reasons, requests, dropped, expected, achievedRate: requests / profile.measureSeconds,
    correctness, httpErrorRate, p95Ms}, null, 2) + '\n' };
}
