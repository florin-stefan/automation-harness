const api = window.harness;
const $ = id => document.getElementById(id);
const input = $('request');
const dialog = $('dialog');
const body = $('dialog-body');
let project;
let busy = false;
let pickerOpen = false;
let selected = 0;
let draft;

function element(tag, text) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  return item;
}
function button(title, onClick, primary = false) {
  const item = element('button', title);
  item.type = 'button';
  if (primary) item.className = 'primary';
  item.onclick = async () => {
    try { await onClick(); } catch (error) { $('status').textContent = message(error); }
  };
  return item;
}
const message = error => error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
function setProject(value) {
  project = value;
  $('name').textContent = value?.name ?? 'Open a project';
  $('location').textContent = value?.folder ?? '';
  const target = value?.targets.selected;
  $('start').textContent = target ? target.name + ' · Attached web ' + target.web + (target.api ? ' · API ' + target.api : '')
    : value?.start ? value.manager + ' run ' + value.start : '';
  $('targets').disabled = !value;
  $('history').disabled = !value;
  $('api-requests').disabled = !target?.api;
  $('work-item').disabled = !value;
  $('plugin-trust').hidden = !value || value.pluginTrust.state === 'none';
  input.disabled = !value;
  renderPicker();
}
function matches() {
  const match = /^\/([^\s]*)/.exec(input.value);
  const query = match?.[1].toLowerCase() ?? '';
  return (project?.commands ?? []).filter(command =>
    [command.name, command.detail].some(item => item.toLowerCase().includes(query)));
}
function renderPicker() {
  $('picker').hidden = !project || busy || (!pickerOpen && !input.value.startsWith('/'));
  const choices = $('choices');
  choices.replaceChildren();
  if ($('picker').hidden) return;
  for (const [index, command] of matches().entries()) {
    const row = button('', () => choose(command));
    row.className = 'choice';
    row.setAttribute('aria-selected', String(index === selected));
    row.append(element('code','/' + command.name + (command.instructions?.includes('{{args}}') ? ' <argument>' : '')),
      element('small', command.detail));
    choices.append(row);
  }
  if (!choices.childElementCount) choices.append(element('p','No matching commands.'));
}
function choose(command) {
  if (command.instructions?.includes('{{args}}') && !new RegExp('^/' + command.name + '\\s+\\S','i').test(input.value)) {
    input.value = '/' + command.name + ' ';
    input.focus();
    renderPicker();
    return;
  }
  const exact = input.value.split(/\s/)[0].toLowerCase() === '/' + command.name.toLowerCase();
  return run('submit', exact ? input.value : '/' + command.name);
}
async function run(channel, value, errorOutput) {
  if (busy) return;
  busy = true; $('project').disabled = true; input.disabled = true;
  $('status').textContent = 'Running request…'; $('log').textContent = ''; $('reports').replaceChildren();
  renderPicker();
  try {
    const result = await api.call(channel, value);
    if (result?.apiCatalog) {
      $('status').textContent = 'Choose a documented API request.';
      showAPI(result.apiCatalog);
    } else if (result?.proposal) {
      $('status').textContent = 'Review the proposed test.';
      const pre = element('pre', result.proposal.diff);
      const source = result.proposal.workItem ? [element('p', result.proposal.workItem)] : [];
      show('Review proposed test', ...source, pre, button('Discard', async () => { await api.call('approve', false); dialog.close(); $('status').textContent = 'Proposal discarded.'; }),
        button('Approve and run', () => { dialog.close(); return run('approve', true); }, true));
    } else if (result?.handoff) {
      $('status').textContent = 'Release ' + result.handoff.status.toLowerCase() + ' · ' + result.handoff.candidate;
    } else if (result?.runs) {
      $('status').textContent = result.runs.map(item => item.entry.outcome + ' · ' + item.entry.title).join('  |  ');
      $('log').textContent = result.runs.map(item => item.log).join('\n');
      $('reports').replaceChildren(...result.runs.map(item => button('Open report · ' + item.entry.title, () => api.call('report', item.entry.id))));
      await refresh();
    }
    if (value?.startsWith?.('/')) input.value = '';
  } catch (error) {
    $('status').textContent = message(error);
    if (errorOutput) errorOutput.textContent = message(error);
  } finally {
    busy = false; $('project').disabled = false; input.disabled = !project; pickerOpen = false;
    renderPicker();
  }
}
function submit() {
  if (!project || !input.value.trim()) return;
  if (input.value.startsWith('/') && !input.value.trim().includes(' ')) {
    const candidates = matches();
    const exact = candidates.find(command => '/' + command.name.toLowerCase() === input.value.trim().toLowerCase());
    if (exact || candidates[selected]) return choose(exact ?? candidates[selected]);
  }
  return run('submit', input.value);
}
function show(title, ...contents) {
  $('dialog-title').textContent = title;
  body.replaceChildren(...contents);
  if (!dialog.open) dialog.showModal();
}
function field(title, type = 'text', value = '') {
  const label = element('label',title);
  const control = element(type === 'textarea' ? 'textarea' : 'input');
  if (type !== 'textarea') control.type = type;
  control.value = value;
  label.append(control);
  return [label, control];
}
async function refresh() { setProject(await api.call('state')); }
$('work-item').onclick = () => {
  const sourceLabel = element('label', 'Source');
  const source = element('select');
  source.id = 'work-item-source';
  sourceLabel.htmlFor = source.id;
  source.append(new Option('Azure DevOps Services', 'azure'), new Option('Jira Cloud', 'jira'),
    new Option('Paste from Jira or another tracker', 'paste'));
  const [urlLabel, url] = field('Work item URL', 'url');
  const [tokenLabel, token] = field('Azure DevOps read-only token', 'password');
  const [brokerLabel, broker] = field('Jira OAuth service URL', 'url');
  const [jiraUrlLabel, jiraUrl] = field('Jira issue URL', 'url');
  const [jiraFieldLabel, jiraField] = field('Jira requirements field ID (optional)');
  jiraField.placeholder = 'customfield_12345';
  const [titleLabel, title] = field('Work item title');
  const [referenceLabel, reference] = field('Issue ID (optional)');
  const [requirementsLabel, requirements] = field('Acceptance criteria or bug reproduction and expected result', 'textarea');
  const error = element('p');
  error.setAttribute('role', 'status');
  const jiraNotice = element('p');
  jiraNotice.setAttribute('role', 'status');
  let jiraState = {};
  let importing = false;
  let connecting = false;
  const connect = button('Connect Jira', async () => {
    error.textContent = '';
    connecting = true;
    renderSource();
    try { jiraState = await api.call('jira-connect', broker.value); }
    catch (failure) { error.textContent = message(failure); }
    finally { connecting = false; renderSource(); }
  });
  const disconnect = button('Disconnect Jira', async () => {
    jiraState = await api.call('jira-disconnect');
    renderSource();
  });
  const load = button('Import work item', async () => {
    importing = true;
    renderSource();
    error.textContent = 'Importing work item…';
    try {
      const drafts = {
        azure: { source: 'azure', url: url.value, token: token.value },
        jira: { source: 'jira', url: jiraUrl.value, requirementsField: jiraField.value },
        paste: { source: 'paste', title: title.value, reference: reference.value, requirements: requirements.value },
      };
      const draft = drafts[source.value];
      token.value = '';
      const item = await api.call('work-item-import', draft);
      if (load.isConnected && dialog.open) showWorkItem(item);
    } catch (failure) {
      error.textContent = message(failure);
    } finally {
      importing = false;
      renderSource();
    }
  }, true);
  function renderSource() {
    const azure = source.value === 'azure';
    const jira = source.value === 'jira';
    const paste = source.value === 'paste';
    for (const label of [urlLabel, tokenLabel]) label.hidden = !azure;
    for (const item of [brokerLabel, jiraUrlLabel, jiraFieldLabel, connect, disconnect, jiraNotice]) item.hidden = !jira;
    for (const label of [titleLabel, referenceLabel, requirementsLabel]) label.hidden = !paste;
    const waiting = connecting || jiraState.connecting;
    source.disabled = importing;
    broker.disabled = waiting || jiraState.connected;
    connect.disabled = waiting || jiraState.connected || importing;
    disconnect.disabled = (!waiting && !jiraState.connected) || importing;
    jiraNotice.textContent = waiting ? 'Complete Jira authorization in your browser.' : jiraState.connected ? 'Jira connected for this session.' : '';
    load.disabled = importing || (jira && !jiraState.connected);
    load.textContent = paste ? 'Review requirements' : 'Import work item';
  }
  source.onchange = async () => {
    error.textContent = '';
    renderSource();
    if (source.value === 'jira') {
      try {
        jiraState = await api.call('jira-status');
        if (!broker.value) broker.value = jiraState.broker;
      } catch (failure) { error.textContent = message(failure); }
      renderSource();
    }
  };
  renderSource();
  show('Work item', sourceLabel, source, urlLabel, tokenLabel, brokerLabel, connect, disconnect, jiraNotice,
    jiraUrlLabel, jiraFieldLabel, titleLabel, referenceLabel, requirementsLabel, load, error);
};

function showWorkItem(item) {
  const sections = [['Description', item.description], ['Acceptance criteria', item.acceptance], ['Reproduction', item.reproduction]];
  const preview = element('pre', sections.filter(([, content]) => content).map(([label, content]) => `${label}\n${content}`).join('\n\n'));
  preview.className = 'work-item-preview';
  const [focusLabel, focus] = field('Scenario or expected result (optional)', 'textarea');
  const error = element('p');
  error.setAttribute('role', 'status');
  const draft = button('Draft with OpenAI', async () => {
    draft.disabled = true;
    error.textContent = 'Drafting test…';
    try { await run('work-item-draft', focus.value, error); }
    finally { draft.disabled = false; }
  }, true);
  show('Review work item', element('strong', [item.reference, item.type, item.title].filter(Boolean).join(' · ')), preview, focusLabel,
    element('p', 'Drafting sends this preview, your focus and selected repository evidence to OpenAI.'), draft, error);
}

$('project').onclick = async () => {
  try { setProject(await api.call('open-project')); $('status').textContent = project ? 'Ready' : 'Choose a web app folder.'; }
  catch (error) { $('status').textContent = message(error); }
};
$('plugin-trust').onclick = async () => {
  try {
    setProject(await api.call('plugin-trust', 'status'));
    const { state, error } = project.pluginTrust;
    const descriptions = {
      trusted: 'Plugins are trusted for this project.',
      untrusted: 'Review the plugin files before trusting this project.',
      changed: 'Plugin files changed. Review them before renewing trust.',
      none: 'This project has no plugin checks.',
    };
    const entries = element('ul');
    for (const command of project.commands.filter(command => command.pluginEntry)) {
      entries.append(element('li', '/' + command.name + ' · ' + command.pluginEntry));
    }
    const controls = [];
    if (['untrusted','changed','trusted'].includes(state)) {
      const operation = state === 'trusted' ? 'revoke' : 'grant';
      controls.push(button(operation === 'grant' ? 'Trust plugins' : 'Revoke plugin trust', async () => {
        setProject(await api.call('plugin-trust', operation));
        dialog.close();
        $('status').textContent = operation === 'grant' ? 'Plugin trust granted.' : 'Plugin trust revoked.';
      }));
    }
    show('Plugin trust', element('p', project.folder), element('p', descriptions[state] ?? error), entries,
      element('p', 'Plugin runners execute with your user account’s permissions.'), ...controls);
  } catch (error) { $('status').textContent = message(error); }
};
$('commands').onclick = () => { pickerOpen = !pickerOpen; if (!pickerOpen && input.value.startsWith('/')) input.value=''; input.focus(); renderPicker(); };
$('composer').onsubmit = event => { event.preventDefault(); void submit(); };
input.oninput = () => { selected = 0; renderPicker(); };
input.onkeydown = event => {
  if (event.key === 'Escape') { pickerOpen = false; if (input.value.startsWith('/')) input.value=''; renderPicker(); }
  if (!event.shiftKey && event.key === 'Enter') { event.preventDefault(); void submit(); }
  if (!$('picker').hidden && ['ArrowDown','ArrowUp'].includes(event.key) && matches().length) {
    event.preventDefault();
    selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + matches().length) % matches().length;
    renderPicker(); $('choices').children[selected]?.scrollIntoView({block:'nearest'});
  }
};
$('close').onclick = () => dialog.close();
dialog.addEventListener('close', () => { if ($('dialog-title').textContent === 'Review proposed test' && !busy) void api.call('approve', false); });
$('history').onclick = async () => {
  try {
    const rows = await api.call('history');
    show('Run history', button('Release handoff', () => {
      const [label, ref] = field('Candidate commit or tag', 'text', 'HEAD');
      const generate = runChecks => { dialog.close(); return run('handoff', {ref:ref.value, run:runChecks}); };
      show('Release handoff', label, button('Build report', () => generate(false)),
        button('Run checks and build report', () => generate(true), true));
    }), ...(rows.length ? rows.map(item => {
      const row = element('div'); row.className = 'row';
      row.append(element('span', item.date + ' · ' + item.outcome + ' · ' + item.title + (item.target ? ' · ' + item.target.name : '')),
        button('Open report', () => api.call('report',item.id)));
      if (item.outcome !== 'Passed' && item.action !== 'api-request') row.append(button('Rerun', () => { dialog.close(); return run('rerun',item.id); }));
      return row;
    }) : [element('p','No runs recorded.')]));
  } catch (error) { $('status').textContent = message(error); }
};
function showAPI(catalog) {
  const source = element('p', catalog.target + ' · ' + catalog.operations.length + ' operations');
  source.className = 'hint';
  const [filterLabel,filter] = field('Filter operations', 'search');
  const picker = element('select');
  picker.setAttribute('aria-label', 'Operation');
  picker.size = 6;
  const fields = element('div');
  fields.className = 'request-fields';
  const heading = element('p');
  const details = element('p');
  details.className = 'hint';
  const responses = element('p');
  responses.className = 'hint';
  const [tokenLabel,token] = field('Bearer token (optional)', 'password');
  token.autocomplete = 'off';
  const [jsonLabel,jsonBody] = field('JSON body', 'textarea');
  jsonBody.rows = 4;
  const feedback = element('p');
  feedback.setAttribute('role', 'status');
  const result = element('pre');
  const reportActions = element('div');
  let selectedOperation;
  let controls = new Map();
  let sending = false;

  const savePanel = element('details');
  savePanel.className = 'saved-api-form';
  const [checkLabel,checkName] = field('Check name');
  checkName.placeholder = 'product-details';
  const [expectedLabel,expectedStatus] = field('Expected HTTP status', 'number', '200');
  expectedStatus.min = '100';
  expectedStatus.max = '599';
  const [assertionsLabel,assertions] = field('Response fields (JSON Pointer to expected value)', 'textarea');
  assertions.rows = 3;
  assertions.placeholder = '{"/id":"p-101","/currency":"USD"}';
  const savedFeedback = element('p');
  savedFeedback.setAttribute('role', 'status');

  function requestInputs() {
    return {
      operation: selectedOperation.id,
      parameters: Object.fromEntries([...controls].map(([id, control]) => [id, control.value])),
      body: jsonBody.value,
      bearer: token.value,
    };
  }

  const save = button('Save check', async () => {
    if (!selectedOperation || sending) return;
    save.disabled = true;
    try {
      const result = await api.call('api-save-check', {
        ...requestInputs(), name: checkName.value, status: expectedStatus.value, fields: assertions.value,
      });
      setProject(result.project);
      savedFeedback.textContent = 'Saved /' + result.name + '. Run it from the command picker.';
    } catch (error) {
      savedFeedback.textContent = message(error);
    } finally {
      save.disabled = false;
    }
  }, true);
  savePanel.append(element('summary','Save as check'), checkLabel, expectedLabel, assertionsLabel, save, savedFeedback);

  const send = button('Send request', async () => {
    if (sending || !selectedOperation) return;
    sending = true;
    send.disabled = true;
    picker.disabled = true;
    filter.disabled = true;
    feedback.textContent = 'Sending request…';
    result.textContent = '';
    reportActions.replaceChildren();
    try {
      const { entry, response } = await api.call('api-run', requestInputs());
      feedback.textContent = 'HTTP ' + response.status + ' · ' + response.elapsedMs + ' ms';
      let output = response.text;
      if (response.contentType?.includes('json') && !response.truncated) {
        try { output = JSON.stringify(JSON.parse(output), null, 2); } catch { /* display original body */ }
      }
      result.textContent = output + (response.truncated ? '\n[Preview truncated at 96 KiB]' : '');
      reportActions.append(button('Open saved report', () => api.call('report', entry.id)));
      $('status').textContent = entry.outcome + ' · ' + entry.title;
    } catch (error) {
      feedback.textContent = message(error);
    } finally {
      sending = false;
      send.disabled = false;
      picker.disabled = false;
      filter.disabled = false;
    }
  }, true);

  function select() {
    selectedOperation = catalog.operations.find(operation => operation.id === picker.value);
    controls = new Map();
    fields.replaceChildren();
    feedback.textContent = '';
    result.textContent = '';
    reportActions.replaceChildren();
    jsonBody.value = '';
    const operation = selectedOperation;
    savePanel.hidden = !operation;
    savedFeedback.textContent = '';
    expectedStatus.value = operation?.responses.find(item => /^2[0-9]{2}$/.test(item.status))?.status ?? '200';
    heading.textContent = operation ? operation.id + (operation.summary ? ' · ' + operation.summary : '') : 'No matching operations';
    details.textContent = operation?.bearer ? 'Swagger documents bearer authentication for this operation.' : '';
    responses.textContent = operation?.responses.length ? 'Documented statuses ' + operation.responses.map(item => item.status).join(', ') : '';
    send.disabled = !operation || Boolean(operation?.body?.required && !operation.body.media);
    send.textContent = operation ? 'Send ' + operation.method + ' request' : 'Send request';
    jsonLabel.hidden = !operation?.body?.media;
    jsonBody.required = operation?.body?.required ?? false;
    jsonBody.placeholder = operation?.body?.requiredFields?.length ? 'Required fields: ' + operation.body.requiredFields.join(', ') : '';
    tokenLabel.hidden = !operation;
    if (operation?.body?.required && !operation.body.media) details.textContent = 'This operation requires a non-JSON body.';
    for (const parameter of operation?.parameters ?? []) {
      const [label,control] = field(parameter.name + ' · ' + parameter.location + (parameter.required ? ' (required)' : ''),
        parameter.location === 'cookie' || /key|token|secret|auth/i.test(parameter.name) ? 'password' : 'text');
      control.required = parameter.required;
      if (parameter.description) control.title = parameter.description;
      if (parameter.choices?.length) control.placeholder = parameter.choices.join(', ');
      controls.set(parameter.id, control);
      fields.append(label);
    }
  }
  function filterOperations() {
    const current = picker.value;
    const query = filter.value.trim().toLowerCase();
    const matches = catalog.operations.filter(item => [item.id,item.summary,...item.tags].some(text => text.toLowerCase().includes(query)));
    picker.replaceChildren(...matches.map(operation => new Option(operation.id + (operation.summary ? ' · ' + operation.summary : ''), operation.id)));
    picker.value = matches.some(operation => operation.id === current) ? current : matches[0]?.id ?? '';
    select();
  }
  filter.oninput = filterOperations;
  picker.onchange = select;
  filterOperations();
  show(catalog.title + ' · API requests', source, filterLabel, picker, heading, details, responses,
    fields, jsonLabel, tokenLabel, send, feedback, result, reportActions, savePanel);
}
$('api-requests').onclick = () => run('api-discover');
$('targets').onclick = () => {
  if (!project) return;
  const picker = element('select');
  picker.setAttribute('aria-label', 'Saved target profile');
  picker.append(new Option('Repository defaults', ''));
  for (const saved of project.targets.profiles) picker.append(new Option(saved.name, saved.name));
  picker.value = project.targets.active ?? '';
  const [nameLabel,name] = field('Profile name');
  const [webLabel,web] = field('Web URL', 'url');
  const [apiLabel,apiURL] = field('API URL (optional)', 'url');
  const fill = () => {
    const selected = project.targets.profiles.find(item => item.name === picker.value);
    name.value = selected?.name ?? '';
    web.value = selected?.web ?? '';
    apiURL.value = selected?.api ?? '';
  };
  picker.onchange = fill;
  fill();
  const help = element('p', 'Attached checks use these local HTTP services. Playwright uses the saved web URL and API_URL. Repository defaults restore normal server startup.');
  help.className = 'hint';
  const error = element('p');
  error.setAttribute('role', 'status');
  async function update(value) {
    try {
      setProject(await api.call('targets', value));
      $('status').textContent = 'Target profile updated.';
      dialog.close();
    } catch (issue) { error.textContent = message(issue); }
  }
  const actions = element('div');
  actions.className = 'actions';
  actions.append(button('Use selected profile', () => update({ activate: picker.value })),
    button('Save and use profile', () => update({ name: name.value, web: web.value, api: apiURL.value }), true));
  show('Target profiles', picker, nameLabel, webLabel, apiLabel, help, error, actions);
};
$('settings').onclick = async () => {
  try {
    const settings = await api.call('settings');
    const [keyLabel,key] = field('OpenAI API key','password');
    const [k6Label,k6] = field('k6 executable (optional)','text',settings.k6);
    const [zapLabel,zap] = field('ZAP jar (optional)','text',settings.zapJar);
    const [javaLabel,java] = field('Java executable (optional)','text',settings.java);
    const hint = element('p', settings.secure ? 'API keys are encrypted with your OS credential store.' : 'The OS credential store is unavailable. A key can be used for this session.');
    hint.className = 'hint';
    show('Settings', keyLabel,hint,k6Label,zapLabel,javaLabel,button('Save', async () => {
      setProject(await api.call('settings',{key:key.value,k6:k6.value,zapJar:zap.value,java:java.value})); key.value=''; dialog.close();
    },true));
  } catch (error) { $('status').textContent = message(error); }
};
$('custom').onclick = () => {
  const choose = element('select');
  choose.append(new Option('New command',''));
  for (const command of project.commands.filter(item => item.instructions)) choose.append(new Option('/' + command.name,command.id));
  const [nameLabel,name] = field('Command name');
  const [textLabel,text] = field('Instructions','textarea'); text.rows = 5;
  const update = () => {
    draft = project.commands.find(command => command.id === choose.value);
    name.value = draft?.name ?? ''; text.value = draft?.instructions ?? '';
  };
  choose.onchange = update; update();
  const hint = element('p','Use {{args}} to insert text after the command. Commit .qa-harness-commands.json to share it.');
  hint.className = 'hint';
  const error = element('p'); error.setAttribute('role','status');
  show('Project commands',choose,nameLabel,textLabel,hint,error,button('Save to repo',async () => {
    try {
      setProject(await api.call('save-command',{id:draft?.id,name:name.value,instructions:text.value}));
      dialog.close(); renderPicker();
    } catch (issue) { error.textContent = message(issue); }
  },true));
};
await refresh();
