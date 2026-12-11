export {}

type FileDiff = { file: string; diff: string; added: number; removed: number }
type Check = { name: string; command: string[] }
type CheckResult = { name: string; passed: boolean; output: string }
type Proposal = { id: string; files: FileDiff[]; manualText?: string; checks?: CheckResult[]; verifying?: boolean; verificationError?: string }
type Usage = { input_tokens: number | null; output_tokens: number | null; api_cost_cents: number | null }
type ThemePreference = 'light' | 'dark' | 'system'
type LocalProvider = 'ollama' | 'lmstudio'
type UsageTotals = { requests: number; reported: number; tokens: number; cents: number; unpriced: number }
type ProposalResult = { id: string | null; files: FileDiff[]; cancelled?: boolean; usage?: Usage }
type ManualResult = Omit<FileDiff, 'file'> & { id: string | null }
type Agent = {
  name: string
  provider: string
  model: string
  models: string[]
  files?: string[]
  task: string
  message: string
  error: boolean
  running: boolean
  run?: string
  stopping?: boolean
  modelRequest: number
  skills: Set<string>
  instructions: string
  history: { task: string; outcome: string }[]
  proposal?: Proposal
}
type Source = { content: string }
type Project = { id: string; root: string; version: string; files: string[]; branch: string }
type ProjectReply = Project | { root: null; version: string; files: []; branch: null }
type FileTree = { folders: Map<string, FileTree>; files: string[] }

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error('Missing element: ' + id)
  return element as T
}

const layout = document.querySelector<HTMLElement>('.layout')!
const workbenchDialog = byId<HTMLDialogElement>('workspace-dialog')
const dialogContent = byId('dialog-content')
const topRun = byId<HTMLButtonElement>('top-run')
const topStop = byId<HTMLButtonElement>('top-stop')
const topReview = byId<HTMLButtonElement>('top-review')
const statusReview = byId<HTMLButtonElement>('status-review')
const layoutToggle = byId<HTMLButtonElement>('top-layout')
const projectToggle = byId<HTMLButtonElement>('toggle-project')
const agentsToggle = byId<HTMLButtonElement>('toggle-agents')
const project = byId('project')
const files = byId('files')
const filter = byId<HTMLInputElement>('filter')
const fileName = byId('file-name')
const editor = byId<HTMLTextAreaElement>('editor')
const reviewEdit = byId<HTMLButtonElement>('review-edit')
const apply = byId<HTMLButtonElement>('apply')
const discard = byId<HTMLButtonElement>('discard')
const editorView = byId('editor-view')
const reviewView = byId('review-view')
const editorEmpty = byId('editor-empty')
const editorTab = byId<HTMLButtonElement>('show-editor')
const reviewTab = byId<HTMLButtonElement>('show-review')
const theme = byId<HTMLButtonElement>('theme')
const taskForm = byId<HTMLFormElement>('task-form')
const diffs = byId('diffs')
const stats = byId('diff-stats')
const provider = byId<HTMLSelectElement>('provider')
const model = byId<HTMLInputElement>('model')
const models = byId('models')
const refresh = byId<HTMLButtonElement>('refresh')
const task = byId<HTMLTextAreaElement>('task')
const propose = byId<HTMLButtonElement>('propose')
const status = byId('status')
const filePicker = byId<HTMLSelectElement>('file-picker')
const assignFile = byId<HTMLButtonElement>('assign-file')
const addAgent = byId<HTMLButtonElement>('show-add-agent')
const addAgentForm = byId<HTMLFormElement>('add-agent-form')
const agentName = byId<HTMLInputElement>('agent-name')
const providerNames: Record<string, string> = {
  ollama: 'Ollama', lmstudio: 'LM Studio', openrouter: 'OpenRouter',
  deepseek: 'DeepSeek', gemini: 'Gemini', mistral: 'Mistral',
}
const skills = [
  { id: 'style', name: 'Project style', instruction: 'Match existing formatting, naming, and conventions.' },
  { id: 'cpp', name: 'C++ optimization', instruction: 'Preserve correctness and focus on measurable hot paths and allocation overhead.' },
  { id: 'checks', name: 'Strict checks', instruction: 'Consider bounds, lifetimes, and undefined behavior. Add regression tests if their files are assigned.' },
  { id: 'small', name: 'Small diffs', instruction: 'Keep changes narrowly scoped to the task. Avoid unrelated refactors.' },
]
let checks: Check[] = []
let verifyAutomatically = false
let configuredKeys: string[] = []
let openingProject = false
let appVersion = ''
let tracked: string[] = []
let selected: string | undefined
let original: string | undefined
let newline = ''
let workspaceInfo: Project | undefined
let editorBusy = false
let active = createAgent('Local assistant')
const agents = [active]
const openFolders = new Set<string>()
const sessionUsageKey = 'agentdock-session-usage'
const todayUsageKey = 'agentdock-today-usage'
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const numbers = new Intl.NumberFormat()
let sessionUsage = readUsage(sessionStorage, sessionUsageKey)

function readUsage(storage: Storage, key: string, day?: string): UsageTotals {
  const empty = { requests: 0, reported: 0, tokens: 0, cents: 0, unpriced: 0 }
  try {
    const saved = JSON.parse(storage.getItem(key) ?? 'null')
    if (!saved || saved.day !== day) return empty
    const totals = { ...empty, ...saved.totals }
    if (Object.keys(empty).every(field => Number.isFinite(totals[field]) && totals[field] >= 0)) {
      return totals
    }
  } catch {
    // The meter can still show current usage when browser storage is unavailable.
  }
  return empty
}

function saveUsage(storage: Storage, key: string, totals: UsageTotals, day?: string) {
  try {
    storage.setItem(key, JSON.stringify({ totals, day }))
  } catch {
    // Browser settings may prevent saving usage between reloads.
  }
}

function todayKey(): string {
  const date = new Date()
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].join('-')
}

let observedDay = todayKey()
let todayUsage = readUsage(localStorage, todayUsageKey, observedDay)

function showUsageTotals() {
  const day = todayKey()
  if (day !== observedDay) {
    observedDay = day
    todayUsage = readUsage(localStorage, todayUsageKey, day)
  }
  for (const [id, totals] of [['session-cost', sessionUsage], ['today-cost', todayUsage]] as const) {
    byId(id).textContent = totals.unpriced && totals.unpriced === totals.requests
      ? '—' : dollars.format(totals.cents / 100) + (totals.unpriced ? '*' : '')
  }
}

async function recordUsage(usage: Usage) {
  const add = (totals: UsageTotals): UsageTotals => ({
    requests: totals.requests + 1,
    reported: totals.reported + Number(usage.input_tokens !== null || usage.output_tokens !== null),
    tokens: totals.tokens + (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0),
    cents: totals.cents + (usage.api_cost_cents ?? 0),
    unpriced: totals.unpriced + Number(usage.api_cost_cents === null),
  })
  sessionUsage = add(sessionUsage)
  saveUsage(sessionStorage, sessionUsageKey, sessionUsage)
  const updateToday = () => {
    showUsageTotals()
    const saved = readUsage(localStorage, todayUsageKey, observedDay)
    todayUsage = add(saved.requests >= todayUsage.requests ? saved : todayUsage)
    saveUsage(localStorage, todayUsageKey, todayUsage, observedDay)
    showUsageTotals()
  }
  if (navigator.locks) {
    await navigator.locks.request(todayUsageKey, updateToday).catch(updateToday)
  } else {
    updateToday()
  }
}

function showUsageDialog() {
  showUsageTotals()
  const panel = document.createElement('div')
  panel.className = 'usage-panel'
  for (const [label, totals] of [['This session', sessionUsage], ['Today', todayUsage]] as const) {
    const section = document.createElement('section')
    const heading = document.createElement('h3')
    heading.textContent = label
    const details = document.createElement('dl')
    for (const [label, value] of [
      ['Reported API cost', dollars.format(totals.cents / 100)],
      ['Responses without reported cost', numbers.format(totals.unpriced)],
      ['Model responses', numbers.format(totals.requests)],
      ['Reported tokens', totals.reported ? numbers.format(totals.tokens) : '—'],
    ]) {
      const term = document.createElement('dt')
      term.textContent = label
      const valueNode = document.createElement('dd')
      valueNode.textContent = value
      details.append(term, valueNode)
    }
    section.append(heading, details)
    panel.append(section)
  }
  const note = document.createElement('p')
  note.textContent = 'Local models have no API charge. Cloud totals include charges reported by the provider.'
  panel.append(note)
  openDialog('Model usage', panel)
}

byId('session-meter').onclick = showUsageDialog
byId('today-meter').onclick = showUsageDialog
window.addEventListener('focus', showUsageTotals)
window.addEventListener('storage', event => {
  if (event.key !== todayUsageKey) return
  observedDay = todayKey()
  todayUsage = readUsage(localStorage, todayUsageKey, observedDay)
  showUsageTotals()
})
showUsageTotals()


function selectView(review: boolean) {
  editorView.hidden = review
  reviewView.hidden = !review
  editorTab.setAttribute('aria-pressed', String(!review))
  reviewTab.setAttribute('aria-pressed', String(review))
}

function setTheme(dark: boolean) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  byId('theme-label').textContent = dark ? 'Light mode' : 'Dark mode'
  theme.querySelector('.theme-glyph')!.textContent = dark ? '☼' : '☾'
}

const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
const savedTheme = localStorage.getItem('agentdock-theme')
let themePreference: ThemePreference = savedTheme === 'dark' || savedTheme === 'system' ? savedTheme : 'light'

function applyThemePreference() {
  setTheme(themePreference === 'dark' || (themePreference === 'system' && systemTheme.matches))
}

function chooseTheme(preference: ThemePreference) {
  themePreference = preference
  localStorage.setItem('agentdock-theme', preference)
  applyThemePreference()
}

applyThemePreference()
systemTheme.addEventListener('change', applyThemePreference)
theme.onclick = () => chooseTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark')

editorTab.onclick = () => selectView(false)
reviewTab.onclick = () => selectView(true)

function createAgent(name: string): Agent {
  return {
    name, provider: 'ollama', model: '', models: [], task: '',
    message: '', error: false, running: false, modelRequest: 0,
    skills: new Set(), instructions: '', history: [],
  }
}

function scopeOf(agent: Agent): string[] {
  return agent.files ?? (selected ? [selected] : [])
}

function showAgents() {
  const list = byId('agent-list')
  const rows = agents.map(agent => {
    const row = document.createElement('button')
    row.type = 'button'
    row.className = 'agent-card'
    row.setAttribute('aria-pressed', String(agent === active))
    row.dataset.working = String(agent.running)

    const avatar = document.createElement('span')
    avatar.className = 'agent-avatar'
    avatar.setAttribute('aria-hidden', 'true')
    avatar.textContent = agent.name.slice(0, 1).toUpperCase()
    const label = document.createElement('span')
    label.className = 'stack'
    const name = document.createElement('strong')
    name.textContent = agent.name
    const modelName = document.createElement('small')
    modelName.textContent = agent.model.trim() || providerNames[agent.provider]
    label.append(name, modelName)
    const state = document.createElement('span')
    state.className = 'agent-state'
    const count = agent.proposal?.files.length
    state.textContent = agent.stopping ? 'Stopping' : agent.running ? 'Working' : agent.proposal?.verifying ? 'Checking' : count ? count + ' to review' : agent.error ? 'Error' : 'Ready'
    row.append(avatar, label, state)
    row.onclick = () => selectAgent(agent)
    return row
  })
  const focusIndex = [...list.children].indexOf(document.activeElement as Element)
  list.replaceChildren(...rows)
  rows[focusIndex]?.focus()
  const tabList = byId('agent-tabs')
  tabList.hidden = !workspaceInfo
  tabList.replaceChildren(...agents.map(agent => {
    const tab = document.createElement('button')
    tab.type = 'button'
    tab.className = 'button quiet'
    tab.setAttribute('aria-pressed', String(agent === active))
    tab.textContent = agent.name
    tab.onclick = () => selectAgent(agent)
    return tab
  }))
  const pending = agents.filter(agent => agent.proposal).length
  const working = agents.filter(agent => agent.running).length
  byId('pending-count').textContent = String(pending)
  byId('top-pending').textContent = String(pending)
  statusReview.textContent = pending + ' to accept'
  statusReview.disabled = pending === 0
  topReview.disabled = pending === 0
  byId('running-count').textContent = working ? working + ' running' : workspaceInfo ? 'Local workspace' : 'No project open'
}

function showScope() {
  const scope = byId('scope-files')
  scope.replaceChildren()
  const assigned = active.files ?? []
  for (const file of scopeOf(active)) {
    const row = document.createElement('div')
    row.className = 'scope'
    const label = document.createElement('span')
    label.className = 'scope-file'
    label.textContent = file
    label.title = file
    row.append(label)
    if (active.files) {
      const remove = document.createElement('button')
      remove.type = 'button'
      remove.className = 'button quiet remove-file'
      remove.textContent = '×'
      remove.setAttribute('aria-label', 'Remove ' + file + ' from scope')
      remove.disabled = active.running
      remove.onclick = () => {
        active.files = assigned.filter(item => item !== file)
        showScope()
        controls()
      }
      row.append(remove)
    }
    scope.append(row)
  }
  if (!scope.childElementCount) {
    const empty = document.createElement('small')
    empty.textContent = 'Choose a file from the project or assign one here.'
    scope.append(empty)
  }

  const assignable = tracked.filter(file => !assigned.includes(file))
  const previous = filePicker.value
  const options = document.createDocumentFragment()
  options.append(new Option('Choose a file…', ''))
  for (const file of assignable) options.append(new Option(file, file))
  filePicker.replaceChildren(options)
  if (assignable.includes(previous)) filePicker.value = previous
}

function showProviderMode() {
  byId('provider-mode').textContent = ['ollama', 'lmstudio'].includes(active.provider) ? 'Local' : 'Cloud'
}

function showModelOptions(agent: Agent) {
  models.replaceChildren(...agent.models.map(value => new Option(value, value)))
}

function selectAgent(agent: Agent) {
  active = agent
  provider.value = agent.provider
  showProviderMode()
  model.value = agent.model
  task.value = agent.task
  task.placeholder = 'Message ' + agent.name + '…'
  showModelOptions(agent)
  showScope()
  showSkills()
  showAgents()
  showPatch()
  selectView(Boolean(agent.proposal))
  showStatus()
}

async function request<T>(path: string, data?: object): Promise<T> {
  const headers = new Headers()
  if (workspaceInfo) headers.set('X-AgentDock-Project', workspaceInfo.id)
  if (data !== undefined) headers.set('Content-Type', 'application/json')
  const options = data === undefined ? { headers } : {
    method: 'POST', headers, body: JSON.stringify(data),
  }
  const response = await fetch('/api/' + path, options)
  if (!response.ok) {
    const details: { error?: string } = await response.json().catch(() => ({}))
    throw new Error(details.error ?? 'Request failed (' + response.status + ').')
  }
  return response.json() as Promise<T>
}

function showStatus() {
  status.textContent = active.message
  status.dataset.error = String(active.error)
}

function message(agent: Agent, text: string, error = false) {
  agent.message = text
  agent.error = error
  if (agent === active) showStatus()
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function controls() {
  editor.disabled = editorBusy || !selected
  task.disabled = active.running
  propose.disabled = editorBusy || active.running || !!active.proposal || !scopeOf(active).length
  apply.disabled = editorBusy || !active.proposal || active.running || !!active.proposal.verifying
  discard.disabled = editorBusy || !active.proposal || active.running || !!active.proposal.verifying
  addAgent.disabled = !workspaceInfo || openingProject
  byId<HTMLButtonElement>('top-add-agent').disabled = addAgent.disabled
  byId<HTMLButtonElement>('new-chat').disabled = active.running || !!active.proposal || !active.history.length
  byId<HTMLButtonElement>('remove-agent').disabled = editorBusy || active.running || !!active.proposal
  topRun.disabled = propose.disabled || !active.model.trim() || !active.task.trim()
  topStop.disabled = !active.run || !!active.stopping
  provider.disabled = active.running
  model.disabled = active.running
  refresh.disabled = active.running
  filePicker.disabled = active.running || scopeOf(active).length >= 12
  assignFile.disabled = filePicker.disabled || !filePicker.value
  byId('edit-state').hidden = !selected || editor.value === original
  reviewEdit.disabled = editorBusy || active.running || !!active.proposal || !selected || editor.value === original
  for (const button of files.querySelectorAll('button')) button.disabled = editorBusy
}

function showPatch() {
  const proposal = active.proposal
  const proposedFiles = proposal?.files ?? []
  const count = byId('review-count')
  count.hidden = !proposal
  count.textContent = String(proposedFiles.length)
  stats.textContent = proposal
    ? '+' + proposedFiles.reduce((sum, file) => sum + file.added, 0) +
      ' / −' + proposedFiles.reduce((sum, file) => sum + file.removed, 0)
    : ''
  diffs.replaceChildren()

  if (!proposal) {
    const empty = document.createElement('p')
    empty.className = 'diff-empty'
    empty.textContent = 'Generate a proposal or review an edit to see the diff.'
    diffs.append(empty)
  }

  for (const file of proposedFiles) {
    const card = document.createElement('section')
    card.className = 'diff-card'
    const heading = document.createElement('div')
    heading.className = 'diff-heading'
    const name = document.createElement('strong')
    name.textContent = file.file
    heading.append(name)

    const diff = document.createElement('pre')
    diff.className = 'diff-content'
    diff.setAttribute('aria-label', 'Proposed diff for ' + file.file)
    diff.tabIndex = 0
    let inHunk = false
    for (const line of file.diff.replace(/\n$/, '').split('\n')) {
      const row = document.createElement('span')
      if (line.startsWith('@@')) {
        inHunk = true
        row.className = 'hunk'
      } else if (inHunk && line.startsWith('+')) {
        row.className = 'addition'
      } else if (inHunk && line.startsWith('-')) {
        row.className = 'deletion'
      }
      row.textContent = line + '\n'
      diff.append(row)
    }
    const open = action('Open diff', () => openDialog(file.file, diff.cloneNode(true) as HTMLElement))
    open.classList.add('quiet', 'diff-open')
    heading.append(makeElement('span', '+' + file.added + ' / −' + file.removed), open)
    card.append(heading, diff)
    diffs.append(card)
  }
  showVerification()
  showHistory()
  controls()
}

async function editorOperation(agent: Agent, run: () => Promise<void>) {
  if (editorBusy) return
  editorBusy = true
  controls()
  try { await run() } catch (error) { message(agent, errorText(error), true) }
  finally { editorBusy = false; controls(); showAgents() }
}

function fileRow(file: string, shortName: boolean) {
  const button = document.createElement('button')
  button.className = 'tree-file'
  button.type = 'button'
  button.title = file
  button.disabled = editorBusy
  button.setAttribute('aria-current', String(file === selected))

  const icon = document.createElement('span')
  icon.className = 'icon icon-file'
  icon.setAttribute('aria-hidden', 'true')
  const label = document.createElement('span')
  label.textContent = shortName ? file.slice(file.lastIndexOf('/') + 1) : file
  button.append(icon, label)
  button.onclick = () => editorOperation(active, async () => {
    if (editor.value !== original && selected && !confirm('Discard the unsaved editor text?')) return
    const result = await request<Source>('source?file=' + encodeURIComponent(file))
    selected = file
    loadEditor(result.content)
    editor.hidden = false
    editorEmpty.hidden = true
    fileName.textContent = file
    fileName.title = file
    for (const row of files.querySelectorAll('button')) {
      row.setAttribute('aria-current', String(row === button))
    }
    showScope()
    selectView(false)
  })
  return button
}

function renderTree(tree: FileTree, target: HTMLElement, parent = '') {
  for (const [name, folder] of tree.folders) {
    const path = parent + name + '/'
    const detail = document.createElement('details')
    detail.className = 'tree-folder'
    detail.open = openFolders.has(path)
    detail.ontoggle = () => {
      if (detail.open) openFolders.add(path)
      else openFolders.delete(path)
    }

    const summary = document.createElement('summary')
    const icon = document.createElement('span')
    icon.className = 'icon icon-folder'
    icon.setAttribute('aria-hidden', 'true')
    const label = document.createElement('span')
    label.textContent = name
    summary.append(icon, label)

    const children = document.createElement('div')
    children.className = 'tree-children'
    renderTree(folder, children, path)
    detail.append(summary, children)
    target.append(detail)
  }

  for (const file of tree.files) target.append(fileRow(file, true))
}

function showFiles() {
  const query = filter.value.trim().toLowerCase()
  files.replaceChildren()
  if (query) {
    for (const file of tracked.filter(file => file.toLowerCase().includes(query))) {
      files.append(fileRow(file, false))
    }
    if (!files.childElementCount) {
      const empty = document.createElement('small')
      empty.textContent = 'No matching files'
      files.append(empty)
    }
    return
  }

  const root: FileTree = { folders: new Map(), files: [] }
  for (const file of tracked) {
    let node = root
    for (const part of file.split('/').slice(0, -1)) {
      let folder = node.folders.get(part)
      if (!folder) {
        folder = { folders: new Map(), files: [] }
        node.folders.set(part, folder)
      }
      node = folder
    }
    node.files.push(file)
  }
  renderTree(root, files)
}

filter.oninput = showFiles
editor.oninput = () => {
  controls()
  showCursor()
}
editor.addEventListener('select', showCursor)
editor.addEventListener('pointerup', showCursor)
editor.addEventListener('keyup', showCursor)
filePicker.onchange = controls
assignFile.onclick = () => {
  const file = filePicker.value
  if (!file || active.running || scopeOf(active).length >= 12) return
  active.files = [...new Set([...scopeOf(active), file])]
  showScope()
  controls()
}

addAgent.onclick = () => {
  addAgentForm.hidden = !addAgentForm.hidden
  addAgent.setAttribute('aria-expanded', String(!addAgentForm.hidden))
  if (!addAgentForm.hidden) agentName.focus()
}
agentName.oninput = () => agentName.setCustomValidity('')
addAgentForm.onsubmit = event => {
  event.preventDefault()
  const name = agentName.value.trim()
  if (!name) return
  if (agents.some(agent => agent.name.toLowerCase() === name.toLowerCase())) {
    agentName.setCustomValidity('Choose a different agent name.')
    addAgentForm.reportValidity()
    return
  }
  const agent = createAgent(name)
  agent.provider = active.provider
  agent.model = active.model
  agent.models = active.models
  agents.push(agent)
  addAgentForm.reset()
  addAgentForm.hidden = true
  addAgent.setAttribute('aria-expanded', 'false')
  selectAgent(agent)
  task.focus()
}

model.oninput = () => {
  active.model = model.value
  showAgents()
  controls()
}
provider.onchange = () => {
  active.provider = provider.value
  showProviderMode()
  active.modelRequest += 1
  active.model = ''
  active.models = []
  model.value = ''
  showModelOptions(active)
  showAgents()
  controls()
}
task.oninput = () => { active.task = task.value; controls() }
task.onkeydown = event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !propose.disabled) {
    event.preventDefault()
    taskForm.requestSubmit()
  }
}
refresh.onclick = async () => {
  const agent = active
  const attempt = ++agent.modelRequest
  try {
    const result = await request<{ models: string[] }>('models?provider=' + encodeURIComponent(agent.provider))
    if (attempt !== agent.modelRequest) return
    agent.models = result.models
    if (!agent.model && result.models.length) agent.model = result.models[0]
    if (agent === active) {
      model.value = agent.model
      showModelOptions(agent)
    }
    showAgents()
    if (agent === active) controls()
    message(agent, result.models.length ? 'Models loaded.' : 'No models found on the local server.')
  } catch (error) {
    if (attempt === agent.modelRequest) message(agent, errorText(error), true)
  }
}

taskForm.onsubmit = async event => {
  event.preventDefault()
  const agent = active
  const scope = scopeOf(agent)
  if (editorBusy || agent.running || agent.proposal || !scope.length) return
  if (selected && scope.includes(selected) && editor.value !== original &&
      !confirm('Generate a proposal from the saved file on disk?')) return
  agent.model = model.value
  agent.task = task.value
  agent.files = [...scope]
  const instructions = [
    ...skills.filter(skill => agent.skills.has(skill.id)).map(skill => skill.instruction),
    agent.instructions,
    ...agent.history.slice(-4).map(entry => ('Earlier task: ' + entry.task + '\nOutcome: ' + entry.outcome).slice(0, 900)),
  ].filter(Boolean).join('\n')
  agent.running = true
  const run = crypto.randomUUID()
  agent.run = run
  agent.modelRequest += 1
  message(agent, 'Waiting for the local model…')
  showScope()
  showAgents()
  controls()
  try {
    const result = await request<ProposalResult>('agent-proposal', {
      run, files: scope, provider: agent.provider, model: agent.model, task: agent.task, instructions,
    })
    if (result.usage) await recordUsage(result.usage)
    if (result.id) agent.proposal = { id: result.id, files: result.files }
    if (!result.cancelled) agent.history.push({
      task: agent.task, outcome: result.files.length ? result.files.length + ' files proposed.' : 'No changes proposed.',
    })
    if (agent.history.length > 50) agent.history.shift()
    message(agent, result.cancelled ? 'Agent run stopped.' :
      agent.proposal ? 'Review the diff before accepting.' : 'The model returned no changes.')
    if (agent === active && agent.proposal) selectView(true)
    if (verifyAutomatically && agent.proposal && checks.length) void verifyAgent(agent)
  } catch (error) {
    message(agent, errorText(error), true)
  } finally {
    agent.running = false
    agent.run = undefined
    agent.stopping = false
    if (agent === active) {
      showScope()
      showPatch()
    }
    showAgents()
  }
}

reviewEdit.onclick = () => {
  const agent = active
  const file = selected
  if (!file) return
  const replacement = editor.value
  void editorOperation(agent, async () => {
    const content = newline === 'CRLF' ? replacement.replace(/\n/g, '\r\n') : replacement
    const result = await request<ManualResult>('propose', { file, replacement: content })
    if (result.id) {
      agent.proposal = { id: result.id, files: [{ ...result, file }], manualText: replacement }
    }
    if (agent === active) {
      showPatch()
      if (agent.proposal) selectView(true)
    }
    message(agent, agent.proposal ? 'Review the diff before accepting.' : 'The edited text matches the file on disk.')
  })
}

discard.onclick = () => {
  const agent = active
  const proposal = agent.proposal
  if (!proposal) return
  void editorOperation(agent, async () => {
    await request('discard-proposal', { id: proposal.id })
    agent.proposal = undefined
    if (agent === active) {
      showPatch()
      selectView(false)
    }
    message(agent, 'Proposal discarded.')
  })
}

apply.onclick = () => {
  const agent = active
  const proposal = agent.proposal
  if (!proposal) return
  void editorOperation(agent, async () => {
    const result = await request<{ files: (Source & { file: string })[] }>('apply-agent', { id: proposal.id })
    const applied = result.files.find(file => file.file === selected)
    if (applied) {
      const draft = editor.value
      const keepDraft = draft !== original && draft !== proposal.manualText
      loadEditor(applied.content)
      if (keepDraft) editor.value = draft
    }
    agent.proposal = undefined
    if (agent === active) {
      showPatch()
      selectView(false)
    }
    if (!proposal.manualText && agent.history.length) {
      agent.history[agent.history.length - 1].outcome = 'Changes accepted.'
    }
    message(agent, 'Changes applied to the working tree.')
  })
}

function togglePanel(panel: 'project' | 'agents', open: boolean) {
  layout.dataset[panel] = open ? 'open' : 'closed'
  const button = panel === 'project' ? projectToggle : agentsToggle
  button.setAttribute('aria-pressed', String(open))
  layoutToggle.setAttribute('aria-pressed', String(
    layout.dataset.project === 'closed' && layout.dataset.agents === 'closed',
  ))
}

function focusProjectSearch() {
  togglePanel('project', true)
  filter.focus()
  filter.select()
}

function focusAgentControl(control: HTMLElement) {
  togglePanel('agents', true)
  control.focus()
  control.scrollIntoView({ block: 'nearest' })
}

function openPendingReview() {
  const agent = active.proposal ? active : agents.find(item => item.proposal)
  if (agent) selectAgent(agent)
  selectView(true)
}

function openDialog(title: string, content: string | HTMLElement) {
  workbenchDialog.classList.toggle('settings-dialog', title === 'Settings')
  byId('dialog-title').textContent = title
  dialogContent.replaceChildren(content)
  if (!workbenchDialog.open) workbenchDialog.showModal()
}

function makeElement<K extends keyof HTMLElementTagNameMap>(tag: K, text = ''): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  element.textContent = text
  return element
}

function action(text: string, handler: () => void): HTMLButtonElement {
  const button = makeElement('button', text)
  button.className = 'button'
  button.type = 'button'
  button.onclick = handler
  return button
}

function showSkills() {
  const panel = byId('agent-skills')
  panel.replaceChildren(...skills.map(skill => {
    const button = action(skill.name, () => {
      if (active.skills.has(skill.id)) active.skills.delete(skill.id)
      else active.skills.add(skill.id)
      showSkills()
    })
    button.classList.add('skill-toggle')
    button.setAttribute('aria-pressed', String(active.skills.has(skill.id)))
    button.title = skill.instruction
    return button
  }))
}

function showHistory() {
  const panel = byId('agent-history')
  panel.hidden = !active.history.length
  panel.replaceChildren(...active.history.map(entry => {
    const row = makeElement('p')
    row.append(makeElement('strong', entry.task), ' · ' + entry.outcome)
    return row
  }))
}

function showVerification() {
  const proposal = active.proposal
  byId('verification').hidden = !proposal
  const run = byId<HTMLButtonElement>('run-checks')
  run.disabled = !proposal || !!proposal.verifying
  run.textContent = proposal?.verifying ? 'Running…' : proposal?.checks ? 'Run again' : 'Run checks'
  byId('verification-message').textContent = proposal?.verificationError ??
    (checks.length ? '' : 'Configure build, test, or sanitizer commands in Settings → Toolchain.')
  byId('verification-results').replaceChildren(...(proposal?.checks ?? []).map(check => {
    const detail = makeElement('details')
    detail.dataset.passed = String(check.passed)
    detail.append(makeElement('summary', check.name + (check.passed ? ' · Passed' : ' · Failed')),
      makeElement('pre', check.output))
    return detail
  }))
}

async function verifyAgent(agent: Agent) {
  const proposal = agent.proposal
  if (!proposal || proposal.verifying || !checks.length) return
  proposal.verifying = true
  proposal.verificationError = undefined
  if (agent === active) { showVerification(); controls() }
  showAgents()
  try {
    const result = await request<{ checks: CheckResult[] }>('verify-proposal', { id: proposal.id, checks })
    proposal.checks = result.checks
  } catch (error) {
    proposal.verificationError = errorText(error)
  } finally {
    proposal.verifying = false
    if (agent === active) { showVerification(); controls() }
    showAgents()
  }
}

function workspaceSettingsKey(): string {
  return 'agentdock-checks:' + (workspaceInfo?.root ?? '')
}

function commandSettings(panel: HTMLElement) {
  panel.append(makeElement('h3', 'Verification commands'),
    makeElement('p', 'Checks run against a temporary copy of tracked files with the agent’s edits. Enter each command as a JSON array of arguments.'))
  if (!workspaceInfo) panel.append(makeElement('p', 'Open a Git project to save its verification commands.'))
  const fields = ['Build', 'Tests', 'Sanitizers'].map(name => {
    const input = makeElement('input')
    input.setAttribute('aria-label', name + ' command')
    input.placeholder = name === 'Build' ? '["npm","run","build"]' : name === 'Tests' ? '["npm","test"]' : '["ctest","--preset","asan"]'
    const saved = checks.find(check => check.name === name)
    input.value = saved ? JSON.stringify(saved.command) : ''
    panel.append(makeElement('span', name), input)
    return { name, input }
  })
  const auto = makeElement('input')
  auto.type = 'checkbox'
  auto.checked = verifyAutomatically
  const label = makeElement('label')
  label.append(auto, ' Verify when proposals finish')
  const feedback = makeElement('p')
  feedback.className = 'settings-message'
  const save = action('Save verification', () => {
    try {
      const proposed = fields.filter(({ input }) => input.value.trim()).map(({ name, input }) => {
        const command: unknown = JSON.parse(input.value)
        if (!Array.isArray(command) || !command.length || command.length > 32 ||
            !command.every(arg => typeof arg === 'string' && arg.length <= 1024) || !command[0].trim()) {
          throw new Error(name + ' must be a JSON array with a program and optional arguments.')
        }
        return { name, command: command as string[] }
      })
      checks = proposed
      verifyAutomatically = auto.checked
      localStorage.setItem(workspaceSettingsKey(), JSON.stringify({ checks, automatic: verifyAutomatically }))
      showVerification()
      feedback.textContent = 'Verification settings saved.'
      feedback.dataset.error = 'false'
    } catch (error) {
      feedback.textContent = errorText(error)
      feedback.dataset.error = 'true'
    }
  })
  save.disabled = !workspaceInfo
  panel.append(label, save, feedback)
}

function showConnection(id: LocalProvider | 'cloud', text: string, ready = false) {
  const status = byId('welcome-' + id)
  status.textContent = text
  status.dataset.state = ready ? 'ready' : 'idle'
}

function showCloudKeys(keys: string[]) {
  showConnection('cloud', keys.length ? keys.length + (keys.length === 1 ? ' key saved' : ' keys saved') : 'No keys saved', keys.length > 0)
}

async function localModels(provider: LocalProvider): Promise<string[]> {
  try {
    const { models } = await request<{ models: string[] }>('models?provider=' + provider)
    showConnection(provider, models.length ? models.length + (models.length === 1 ? ' model' : ' models') : 'No models', models.length > 0)
    return models
  } catch (error) {
    showConnection(provider, 'Unavailable')
    throw error
  }
}

async function refreshWelcomeConnections() {
  const button = byId<HTMLButtonElement>('welcome-refresh')
  button.disabled = true
  await Promise.allSettled([
    localModels('ollama'),
    localModels('lmstudio'),
    request<{ configured: string[] }>('provider-keys').then(result => showCloudKeys(result.configured), () => showConnection('cloud', 'Unavailable')),
  ])
  button.disabled = false
}

function agentConnections(panel: HTMLElement) {
  panel.append(makeElement('h3', 'Local models'))
  const local = makeElement('select')
  local.setAttribute('aria-label', 'Local server')
  local.append(new Option('Ollama · 127.0.0.1:11434', 'ollama'), new Option('LM Studio · 127.0.0.1:1234', 'lmstudio'))
  const localStatus = makeElement('p')
  localStatus.className = 'settings-message'
  const load = action('Refresh models', async () => {
    const server = local.value === 'lmstudio' ? 'lmstudio' : 'ollama'
    load.disabled = true
    localStatus.dataset.error = 'false'
    try {
      const models = await localModels(server)
      localStatus.textContent = models.join(' · ') || 'No models found on this server.'
    } catch (error) {
      localStatus.textContent = errorText(error)
      localStatus.dataset.error = 'true'
    } finally { load.disabled = false }
  })
  panel.append(local, load, localStatus, makeElement('h3', 'Cloud API keys'),
    makeElement('p', 'Keys stay in the local server session. A cloud agent sends its assigned files to the provider you select.'))
  const feedback = makeElement('p')
  feedback.className = 'settings-message'
  const entries = Object.entries(providerNames).slice(2).map(([id, name]) => {
    const row = makeElement('div')
    row.className = 'provider-entry'
    const label = makeElement('label', name)
    const input = makeElement('input')
    input.type = 'password'
    input.id = 'key-' + id
    input.autocomplete = 'off'
    input.spellcheck = false
    label.htmlFor = input.id
    const update = () => {
      const configured = configuredKeys.includes(id)
      input.placeholder = configured ? 'Key configured for this session' : name + ' API key'
      remove.disabled = !configured
    }
    const change = async (value: string | null) => {
      save.disabled = true
      remove.disabled = true
      try {
        const result = await request<{ configured: string[] }>('provider-keys', { provider: id, key: value })
        configuredKeys = result.configured
        showCloudKeys(configuredKeys)
        input.value = ''
        feedback.textContent = name + (value ? ' key saved for this session.' : ' key removed.')
        feedback.dataset.error = 'false'
      } catch (error) {
        feedback.textContent = errorText(error)
        feedback.dataset.error = 'true'
      } finally {
        save.disabled = false
        update()
      }
    }
    const save = action('Save', () => { if (input.value.trim()) void change(input.value) })
    const remove = action('Remove', () => void change(null))
    update()
    row.append(label, input, save, remove)
    panel.append(row)
    return update
  })
  panel.append(feedback)
  void request<{ configured: string[] }>('provider-keys').then(result => {
    configuredKeys = result.configured
    showCloudKeys(configuredKeys)
    entries.forEach(update => update())
  }).catch(error => {
    feedback.textContent = errorText(error)
    feedback.dataset.error = 'true'
  })
}

type UpdateOffer = { version: string | null; packages: { name: string; size: number }[] }
const updatePreference = 'agentdock-check-for-updates'
const updateNotice = byId('update-notice')
let lastUpdate: UpdateOffer | undefined
let updateRequest: Promise<UpdateOffer> | undefined

function checkUpdates(): Promise<UpdateOffer> {
  updateRequest ??= request<UpdateOffer>('updates').then(offer => {
    lastUpdate = offer
    updateNotice.hidden = !offer.version
    return offer
  }).finally(() => { updateRequest = undefined })
  return updateRequest
}

async function downloadUpdate(version: string, name: string) {
  const response = await fetch('/api/download-update', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version, name }),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(body.error ?? 'Could not download the verified installer.')
  }
  const url = URL.createObjectURL(await response.blob())
  const link = makeElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function showUpdateSettings(panel: HTMLElement) {
  const automatic = makeElement('input')
  automatic.type = 'checkbox'
  automatic.checked = localStorage.getItem(updatePreference) === 'on'
  const label = makeElement('label')
  label.append(automatic, ' Automatically check for updates')
  const feedback = makeElement('p')
  feedback.className = 'settings-message'
  feedback.role = 'status'
  const downloads = makeElement('div')
  downloads.className = 'settings-actions'
  downloads.style.flexWrap = 'wrap'
  const check = action('Check for updates', () => void runCheck())

  function show(offer: UpdateOffer) {
    feedback.textContent = offer.version ? `AgentDock ${offer.version} is available.` : 'No newer verified update is available.'
    downloads.replaceChildren()
    if (!offer.version) return
    const version = offer.version
    for (const { name } of offer.packages) {
      const format = name.split('.').at(-1)
      const button = action('Download .' + format, async () => {
        button.disabled = true
        feedback.dataset.error = 'false'
        feedback.textContent = 'Downloading and verifying the installer…'
        try {
          await downloadUpdate(version, name)
          feedback.textContent = 'Signature verified. Open the download to install the update.'
        } catch (error) {
          feedback.textContent = errorText(error)
          feedback.dataset.error = 'true'
        } finally { button.disabled = false }
      })
      downloads.append(button)
    }
  }

  async function runCheck() {
    check.disabled = true
    downloads.replaceChildren()
    feedback.dataset.error = 'false'
    feedback.textContent = 'Checking signed releases on GitHub…'
    try { show(await checkUpdates()) }
    catch (error) {
      feedback.textContent = errorText(error)
      feedback.dataset.error = 'true'
    } finally { check.disabled = false }
  }

  automatic.onchange = () => {
    localStorage.setItem(updatePreference, automatic.checked ? 'on' : 'off')
    if (automatic.checked) void runCheck()
  }
  panel.append(label, check, feedback, downloads)
  if (lastUpdate) show(lastUpdate)
}

function openSettings(start = 'Agents & Keys') {
  const container = makeElement('div')
  const tabs = makeElement('nav')
  tabs.className = 'settings-tabs'
  tabs.setAttribute('aria-label', 'Settings sections')
  const content = makeElement('div')
  content.className = 'settings-content'
  const sections = ['Agents & Keys', 'Skills', 'Appearance', 'Shortcuts', 'Toolchain', 'Languages', 'About']
  const buttons = sections.map(section => action(section, () => render(section)))
  tabs.append(...buttons)
  container.append(tabs, content)
  openDialog('Settings', container)

  function render(section: string) {
    buttons.forEach(button => button.setAttribute('aria-pressed', String(button.textContent === section)))
    content.replaceChildren()
    switch (section) {
      case 'Agents & Keys':
        agentConnections(content)
        break
      case 'Skills': {
        content.append(makeElement('h3', active.name + '’s instructions'))
        const instructions = makeElement('textarea')
        instructions.setAttribute('aria-label', 'Custom agent instructions')
        instructions.maxLength = 4000
        instructions.rows = 4
        instructions.value = active.instructions
        instructions.oninput = () => { active.instructions = instructions.value }
        content.append(instructions, makeElement('p', 'Toggle built-in skills in the Agents panel. Enabled skills are sent with the next task.'))
        break
      }
      case 'Appearance': {
        const panel = byId<HTMLTemplateElement>('settings-template').content.firstElementChild!.cloneNode(true) as HTMLElement
        content.append(panel)
        const themeChoice = byId<HTMLSelectElement>('settings-theme')
        const projectChoice = byId<HTMLInputElement>('settings-project')
        const agentsChoice = byId<HTMLInputElement>('settings-agents')
        themeChoice.value = themePreference
        projectChoice.checked = layout.dataset.project !== 'closed'
        agentsChoice.checked = layout.dataset.agents !== 'closed'
        themeChoice.onchange = () => chooseTheme(themeChoice.value as ThemePreference)
        projectChoice.onchange = () => togglePanel('project', projectChoice.checked)
        agentsChoice.onchange = () => togglePanel('agents', agentsChoice.checked)
        byId('settings-models').onclick = () => render('Agents & Keys')
        byId('settings-usage').onclick = showUsageDialog
        break
      }
      case 'Shortcuts':
        content.append(makeElement('p', 'Ctrl/⌘ + O · Open a Git project'),
          makeElement('p', 'Ctrl/⌘ + P · Find a file'), makeElement('p', 'Ctrl/⌘ + Enter · Send the current task'))
        break
      case 'Toolchain':
        commandSettings(content)
        break
      case 'Languages': {
        const totals = new Map<string, number>()
        for (const file of tracked) {
          const language = fileLanguage(file)
          if (language !== 'Plain text') totals.set(language, (totals.get(language) ?? 0) + 1)
        }
        if (!totals.size) content.append(makeElement('p', workspaceInfo ? 'No supported file types detected in this project.' : 'Open a Git project to see its languages.'))
        for (const [language, count] of [...totals].sort(([a], [b]) => a.localeCompare(b))) {
          content.append(makeElement('p', language + ' · ' + count + (count === 1 ? ' file' : ' files')))
        }
        break
      }
      case 'About': {
        const repo = makeElement('a', 'GitHub repository and releases')
        repo.href = 'https://github.com/meradarius299/AgentDock-IDE'
        content.append(makeElement('h3', 'AgentDock IDE ' + appVersion), makeElement('p', 'MIT License'), repo)
        showUpdateSettings(content)
      }
    }
  }
  render(start)
}

async function gitDialog(title: string) {
  const output = document.createElement('pre')
  output.className = 'dialog-git'
  output.textContent = 'Reading repository status…'
  openDialog(title, output)
  try {
    const result = await request<{ output: string }>('git-status')
    output.textContent = result.output || 'No working tree changes.'
  } catch (error) {
    output.textContent = errorText(error)
  }
}

function showActivity() {
  const log = document.createElement('div')
  for (const agent of agents) {
    const row = document.createElement('div')
    const name = document.createElement('strong')
    name.textContent = agent.name
    row.append(name, ' · ' + (agent.message || 'Ready'))
    log.append(row)
  }
  openDialog('Agent activity', log)
}

function showCursor() {
  if (!selected) return
  const leading = editor.value.slice(0, editor.selectionStart)
  const lines = leading.split('\n')
  byId('status-position').textContent = 'Ln ' + lines.length + ', Col ' + (lines[lines.length - 1].length + 1)
}

function fileLanguage(file: string): string {
  const extension = file.split('.').at(-1)?.toLowerCase() ?? ''
  const languageByExtension: Record<string, string> = {
    js: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript',
    rs: 'Rust', cpp: 'C++', cc: 'C++', hpp: 'C++', c: 'C', h: 'C',
    py: 'Python', html: 'HTML', css: 'CSS', json: 'JSON', md: 'Markdown',
    toml: 'TOML', yml: 'YAML', yaml: 'YAML', java: 'Java', go: 'Go',
  }
  return languageByExtension[extension] ?? 'Plain text'
}

function loadEditor(content: string) {
  editor.value = content
  original = editor.value
  const endings = content.match(/\r\n|\r|\n/g) ?? []
  const kinds = new Set(endings)
  newline = kinds.size > 1 ? 'Mixed' : endings[0] === '\r\n' ? 'CRLF' : endings[0] === '\r' ? 'CR' : 'LF'
  byId('status-file').textContent = selected ?? 'No file selected'
  byId('status-eol').textContent = newline
  const language = fileLanguage(selected ?? '')
  byId('status-language').textContent = language
  byId('top-language').textContent = language
  byId<HTMLButtonElement>('file-details').disabled = false
  for (const id of ['status-encoding', 'status-eol', 'status-language', 'status-position']) {
    byId(id).hidden = false
  }
  showCursor()
}

projectToggle.onclick = () => togglePanel('project', layout.dataset.project === 'closed')
agentsToggle.onclick = () => togglePanel('agents', layout.dataset.agents === 'closed')
layoutToggle.onclick = () => {
  const open = layoutToggle.getAttribute('aria-pressed') === 'true'
  togglePanel('project', open)
  togglePanel('agents', open)
}
byId('top-search').onclick = focusProjectSearch
byId('rail-search').onclick = focusProjectSearch
byId('rail-editor').onclick = () => selectView(false)
byId('rail-changes').onclick = openPendingReview
topReview.onclick = openPendingReview
statusReview.onclick = openPendingReview
byId('rail-activity').onclick = showActivity
byId('rail-model').onclick = () => focusAgentControl(provider)
byId('top-settings').onclick = () => openSettings()
byId('project-settings').onclick = () => openSettings()
byId('welcome-models').onclick = () => openSettings()
byId('welcome-tools').onclick = () => openSettings('Toolchain')
byId('welcome-refresh').onclick = () => void refreshWelcomeConnections()
byId('open-project-shortcut').textContent = /Mac/.test(navigator.platform) ? '⌘O' : 'Ctrl+O'
byId('run-checks').onclick = () => {
  if (checks.length) void verifyAgent(active)
  else openSettings('Toolchain')
}
byId('new-chat').onclick = () => {
  if (active.running || active.proposal) return
  active.history = []
  active.task = ''
  active.message = ''
  active.error = false
  selectAgent(active)
}
byId('remove-agent').onclick = () => {
  if (active.running || active.proposal) return
  agents.splice(agents.indexOf(active), 1)
  if (!agents.length) agents.push(createAgent('Local assistant'))
  selectAgent(agents[0])
}
byId('rail-scope').onclick = () => focusAgentControl(filePicker)
byId('top-add-agent').onclick = () => {
  focusAgentControl(addAgent)
  if (addAgentForm.hidden) addAgent.click()
  else agentName.focus()
}
byId('file-details').onclick = () => {
  if (!selected) return
  const details = [selected, byId('status-language').textContent, 'UTF-8 · ' + newline]
  openDialog('File details', details.join('\n'))
}
byId('branch').onclick = () => void gitDialog('Git status')
byId('rail-git').onclick = () => void gitDialog('Source control')
byId('rail-output').onclick = () => void gitDialog('Git output')
byId('rail-about').onclick = () => openDialog(
  'About AgentDock',
  'AgentDock IDE ' + (workspaceInfo?.version ?? '') + '\n' +
    (workspaceInfo?.root ?? '') + '\nMIT License',
)
topRun.onclick = () => taskForm.requestSubmit()
topStop.onclick = async () => {
  const agent = active
  const run = agent.run
  if (!run || agent.stopping) return
  agent.stopping = true
  controls()
  showAgents()
  try {
    let result = await request<{ stopped: boolean }>('cancel-run', { run })
    if (!result.stopped && agent.run === run) {
      await new Promise(resolve => setTimeout(resolve, 120))
      if (agent.run === run) result = await request<{ stopped: boolean }>('cancel-run', { run })
    }
    if (!result.stopped && agent.run === run) message(agent, 'Could not stop the run. Try again.', true)
  } catch (error) {
    message(agent, errorText(error), true)
  } finally {
    if (agent.run === run) agent.stopping = false
    controls()
    showAgents()
  }
}
document.addEventListener('keydown', event => {
  if (!(event.ctrlKey || event.metaKey) || workbenchDialog.open) return
  if (event.key.toLowerCase() === 'p') {
    event.preventDefault()
    focusProjectSearch()
  } else if (event.key.toLowerCase() === 'o') {
    event.preventDefault()
    openProjectDialog()
  }
})

function recentProjects(): string[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem('agentdock-recent-projects') ?? '[]')
    return Array.isArray(items) ? items.filter((item): item is string => typeof item === 'string').slice(0, 7) : []
  } catch { return [] }
}

function showRecentProjects() {
  const list = byId('recent-projects')
  list.replaceChildren(...recentProjects().map(path => {
    const button = action('', () => openProjectDialog(path))
    button.className = 'recent-project'
    button.title = path
    button.setAttribute('aria-description', path)
    const segments = path.split(/[\\/]/).filter(Boolean)
    const icon = makeElement('span')
    icon.className = 'icon icon-folder'
    icon.setAttribute('aria-hidden', 'true')
    const title = makeElement('span')
    title.className = 'stack'
    const parent = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))) || path
    const folder = makeElement('small', segments.length > 2 ? '…/' + segments.at(-2) : parent)
    folder.setAttribute('aria-hidden', 'true')
    title.append(makeElement('strong', segments.at(-1) || path), folder)
    button.append(icon, title)
    return button
  }))
  if (!list.childElementCount) {
    const empty = makeElement('p', 'Projects you open appear here.')
    empty.className = 'recent-empty'
    list.append(empty)
  }
}

function projectView(info: ProjectReply) {
  appVersion = info.version
  const changed = info.root !== (workspaceInfo?.root ?? null)
  workspaceInfo = info.root === null ? undefined : info
  tracked = info.files
  layout.dataset.loaded = String(info.root !== null)
  if (info.root === null) {
    project.textContent = 'Open project…'
    showRecentProjects()
    void refreshWelcomeConnections()
    showAgents()
    controls()
    return
  }
  if (changed) {
    agents.splice(0, agents.length, createAgent('Local assistant'))
    selected = undefined
    original = undefined
    editor.value = ''
    editor.hidden = true
    editorEmpty.hidden = false
    fileName.textContent = 'Choose a file'
    fileName.title = ''
    byId('status-file').textContent = 'No file selected'
    byId('top-language').textContent = 'File'
    byId<HTMLButtonElement>('file-details').disabled = true
    for (const id of ['status-encoding', 'status-eol', 'status-language', 'status-position']) byId(id).hidden = true
    filter.value = ''
    openFolders.clear()
    checks = []
    verifyAutomatically = false
    try {
      const stored = JSON.parse(localStorage.getItem(workspaceSettingsKey()) ?? '{}')
      checks = Array.isArray(stored.checks) ? stored.checks : []
      verifyAutomatically = stored.automatic === true
    } catch { /* Start with empty commands if local settings were removed. */ }
    selectAgent(agents[0])
  }
  byId('branch-name').textContent = info.branch
  project.textContent = info.root.split(/[\\/]/).at(-1) || info.root
  project.title = info.root
  byId('project-name').textContent = project.textContent
  const path = byId('project-path')
  path.textContent = info.root
  path.title = info.root
  byId('project-initial').textContent = project.textContent.slice(0, 2).toUpperCase()
  byId('file-count').textContent = String(tracked.length)
  document.querySelector<HTMLElement>('.project-summary')!.hidden = false
  localStorage.setItem('agentdock-recent-projects', JSON.stringify([info.root, ...recentProjects().filter(path => path !== info.root)].slice(0, 7)))
  showRecentProjects()
  showFiles()
  showScope()
  showAgents()
  controls()
}

function openProjectDialog(initial = '') {
  togglePanel('project', true)
  const form = makeElement('form')
  form.className = 'open-project-form'
  const label = makeElement('label', 'Path to a local Git repository')
  const input = makeElement('input')
  input.id = 'project-folder'
  input.required = true
  input.value = initial
  label.htmlFor = input.id
  const submit = makeElement('button', 'Open project')
  submit.className = 'button primary'
  const feedback = makeElement('p')
  feedback.role = 'status'
  form.append(label, input, submit, feedback)
  const recent = recentProjects()
  if (recent.length) {
    form.append(makeElement('h3', 'Recent projects'))
    for (const path of recent) {
      form.append(action(path.split(/[\\/]/).at(-1) || path, () => {
        input.value = path
        form.requestSubmit()
      }))
    }
  }
  openDialog('Open project', form)
  input.focus()
  form.onsubmit = async event => {
    event.preventDefault()
    if (openingProject) return
    if (editorBusy || agents.some(agent => agent.running || agent.proposal?.verifying)) {
      feedback.textContent = 'Finish or stop the running work before switching projects.'
      return
    }
    if ((editor.value !== original && selected || agents.some(agent => agent.proposal)) &&
        !confirm('Switch projects and discard unsaved edits and proposals?')) return
    openingProject = true
    submit.disabled = true
    try {
      const info = await request<ProjectReply>('open-project', { path: input.value })
      projectView(info)
      workbenchDialog.close()
    } catch (error) {
      feedback.textContent = errorText(error)
    } finally {
      submit.disabled = false
      openingProject = false
      controls()
    }
  }
}

byId('open-project').onclick = () => openProjectDialog()
byId('change-project').onclick = () => openProjectDialog(workspaceInfo?.root)
byId('welcome-open').onclick = () => openProjectDialog()
project.onclick = () => { if (!workspaceInfo) openProjectDialog() }
selectAgent(active)
try {
  projectView(await request<ProjectReply>('project'))
} catch (error) {
  message(active, errorText(error), true)
}
updateNotice.onclick = () => openSettings('About')
function checkUpdatesInBackground() {
  if (localStorage.getItem(updatePreference) === 'on') void checkUpdates().catch(() => {})
}
checkUpdatesInBackground()
window.setInterval(checkUpdatesInBackground, 12 * 60 * 60 * 1000)
