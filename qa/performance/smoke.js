import http from 'k6/http';
import { check, sleep } from 'k6';

const requests = 5;
const target = __ENV.QA_K6_TARGET;
const output = __ENV.QA_K6_OUTPUT;
const local = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?\/$/.test(target || '');
const release = target === __ENV.QA_K6_RELEASE_TARGET + '/' && /^https:\/\/[^/]+\/$/.test(target || '');
if ((!local && !release) || !output) {
  throw new Error('The smoke check requires a loopback server or configured release origin and an output directory.');
}

export const options = {
  scenarios: {
    smoke: { executor: 'shared-iterations', vus: 1, iterations: requests, maxDuration: '20s' },
  },
  thresholds: { checks: ['rate==1'], http_reqs: ['count==5'] },
  summaryTrendStats: ['avg', 'med', 'p(95)', 'max'],
};

export default function () {
  const response = http.get(target, { redirects: 0, timeout: '2s' });
  check(response, {
    'root responds with 2xx': r => r.status >= 200 && r.status < 300,
    'root has a response body': r => Boolean(r.body && r.body.trim()),
  });
  if (__ITER < requests - 1) sleep(1);
}

export function handleSummary(data) {
  const metrics = data.metrics;
  const count = metrics.http_reqs?.values.count ?? 0;
  const rate = metrics.checks?.values.rate;
  const durations = metrics.http_req_duration?.values ?? {};
  const outcome = count !== requests ? 'Incomplete' : rate === 1 ? 'Passed' : 'Failed';
  const ms = value => typeof value === 'number' ? value.toFixed(2) + ' ms' : 'Unavailable';
  const summary = { target, requests: count, expectedRequests: requests, outcome, metrics };
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><title>k6 smoke results</title>
<style>
body{font:16px/1.55 system-ui;max-width:680px;margin:48px auto;padding:0 24px;color:#20242a}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:10px;border-bottom:1px solid #ccc}
</style>
<h1>k6 smoke results</h1><p><strong>${outcome}</strong> · GET <code>${target}</code></p>
<table><tbody>
<tr><th scope="row">Requests</th><td>${count} of ${requests}</td></tr>
<tr><th scope="row">Checks passed</th><td>${rate == null ? 'Unavailable' : (rate * 100).toFixed(0) + '%'}</td></tr>
<tr><th scope="row">Median request duration</th><td>${ms(durations.med)}</td></tr>
<tr><th scope="row">p95 request duration</th><td>${ms(durations['p(95)'])}</td></tr>
<tr><th scope="row">Maximum request duration</th><td>${ms(durations.max)}</td></tr>
</tbody></table>
<p>One virtual user sends five requests, with a one-second pause between requests. Every response must have a 2xx status and a nonempty body. Latency is informational.</p>
</html>`;
  return {
    stdout: `k6 smoke ${outcome.toLowerCase()} · ${count}/${requests} requests · p95 ${ms(durations['p(95)'])}\n`,
    [output + '/k6-summary.json']: JSON.stringify(summary, null, 2) + '\n',
    [output + '/k6-report.html']: html,
  };
}
