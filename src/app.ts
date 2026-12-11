export {}

type FileDiff = { file: string; diff: string; added: number; removed: number }
type Proposal = { id: string; files: FileDiff[]; manualText?: string }
type Usage = { input_tokens: number | null; output_tokens: number | null; api_cost_cents: number }
type ThemePreference = 'light' | 'dark' | 'system'
type UsageTotals = { requests: number; reported: number; tokens: number; cents: number }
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
  proposal?: Proposal
}
type Source = { content: string }
type Project = { root: string; version: string; files: string[]; branch: string }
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
  const empty = { requests: 0, reported: 0, tokens: 0, cents: 0 }
  try {
    const saved = JSON.parse(storage.getItem(key) ?? 'null')
    if (!saved || saved.day !== day) return empty
    const totals = saved.totals
    if (Object.keys(empty).every(field => Number.isSafeInteger(totals?.[field]) && totals[field] >= 0)) {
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
  byId('session-cost').textContent = dollars.format(sessionUsage.cents / 100)
  byId('today-cost').textContent = dollars.format(todayUsage.cents / 100)
}

async function recordUsage(usage: Usage) {
  const add = (totals: UsageTotals): UsageTotals => ({
    requests: totals.requests + 1,
    reported: totals.reported + Number(usage.input_tokens !== null || usage.output_tokens !== null),
    tokens: totals.tokens + (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0),
    cents: totals.cents + usage.api_cost_cents,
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
      ['API cost', dollars.format(totals.cents / 100)],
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
  note.textContent = 'Ollama and LM Studio run locally. Token totals include the counts reported by the model server.'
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
    modelName.textContent = agent.model.trim() || (agent.provider === 'ollama' ? 'Ollama' : 'LM Studio')
    label.append(name, modelName)
    const state = document.createElement('span')
    state.className = 'agent-state'
    const count = agent.proposal?.files.length
    state.textContent = agent.stopping ? 'Stopping' : agent.running ? 'Working' : count ? count + ' to review' : agent.error ? 'Error' : 'Ready'
    row.append(avatar, label, state)
    row.onclick = () => selectAgent(agent)
    return row
  })
  const focusIndex = [...list.children].indexOf(document.activeElement as Element)
  list.replaceChildren(...rows)
  rows[focusIndex]?.focus()
  const pending = agents.filter(agent => agent.proposal).length
  const working = agents.filter(agent => agent.running).length
  byId('pending-count').textContent = String(pending)
  byId('top-pending').textContent = String(pending)
  statusReview.textContent = pending + ' to accept'
  statusReview.disabled = pending === 0
  topReview.disabled = pending === 0
  byId('running-count').textContent = working ? working + ' running' : 'Local workspace'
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

function showModelOptions(agent: Agent) {
  models.replaceChildren(...agent.models.map(value => new Option(value, value)))
}

function selectAgent(agent: Agent) {
  active = agent
  provider.value = agent.provider
  model.value = agent.model
  task.value = agent.task
  task.placeholder = 'Message ' + agent.name + '…'
  showModelOptions(agent)
  showScope()
  showAgents()
  showPatch()
  selectView(Boolean(agent.proposal))
  showStatus()
}

async function request<T>(path: string, data?: object): Promise<T> {
  const options = data === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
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
  apply.disabled = editorBusy || !active.proposal || active.running
  discard.disabled = editorBusy || !active.proposal || active.running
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
    card.append(heading, diff)
    diffs.append(card)
  }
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
      run, files: scope, provider: agent.provider, model: agent.model, task: agent.task,
    })
    if (result.usage) await recordUsage(result.usage)
    if (result.id) agent.proposal = { id: result.id, files: result.files }
    message(agent, result.cancelled ? 'Agent run stopped.' :
      agent.proposal ? 'Review the diff before accepting.' : 'The model returned no changes.')
    if (agent === active && agent.proposal) selectView(true)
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
  byId('dialog-title').textContent = title
  dialogContent.replaceChildren(content)
  if (!workbenchDialog.open) workbenchDialog.showModal()
}

function openSettings() {
  const panel = byId<HTMLTemplateElement>('settings-template').content.firstElementChild!.cloneNode(true) as HTMLElement
  openDialog('Settings', panel)
  const themeChoice = byId<HTMLSelectElement>('settings-theme')
  const projectChoice = byId<HTMLInputElement>('settings-project')
  const agentsChoice = byId<HTMLInputElement>('settings-agents')
  themeChoice.value = themePreference
  projectChoice.checked = layout.dataset.project !== 'closed'
  agentsChoice.checked = layout.dataset.agents !== 'closed'
  themeChoice.onchange = () => chooseTheme(themeChoice.value as ThemePreference)
  projectChoice.onchange = () => togglePanel('project', projectChoice.checked)
  agentsChoice.onchange = () => togglePanel('agents', agentsChoice.checked)
  byId('settings-models').onclick = () => {
    workbenchDialog.close()
    focusAgentControl(provider)
  }
  byId('settings-usage').onclick = showUsageDialog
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

function loadEditor(content: string) {
  editor.value = content
  original = editor.value
  const endings = content.match(/\r\n|\r|\n/g) ?? []
  const kinds = new Set(endings)
  newline = kinds.size > 1 ? 'Mixed' : endings[0] === '\r\n' ? 'CRLF' : endings[0] === '\r' ? 'CR' : 'LF'
  const extension = selected?.split('.').at(-1)?.toLowerCase() ?? ''
  const languageByExtension: Record<string, string> = {
    js: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript',
    rs: 'Rust', cpp: 'C++', cc: 'C++', hpp: 'C++', c: 'C', h: 'C',
    py: 'Python', html: 'HTML', css: 'CSS', json: 'JSON', md: 'Markdown',
    toml: 'TOML', yml: 'YAML', yaml: 'YAML', java: 'Java', go: 'Go',
  }
  byId('status-file').textContent = selected ?? 'No file selected'
  byId('status-eol').textContent = newline
  const language = languageByExtension[extension] ?? 'Plain text'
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
byId('top-settings').onclick = openSettings
byId('project-settings').onclick = openSettings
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
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'p' && !workbenchDialog.open) {
    event.preventDefault()
    focusProjectSearch()
  }
})

selectAgent(active)

try {
  const info = await request<Project>('project')
  tracked = info.files
  workspaceInfo = info
  byId('branch-name').textContent = info.branch
  project.textContent = info.root.split(/[\\/]/).at(-1) ?? info.root
  project.title = info.root
  byId('project-name').textContent = project.textContent
  const path = byId('project-path')
  path.textContent = info.root
  path.title = info.root
  byId('project-initial').textContent = project.textContent.slice(0, 2).toUpperCase()
  byId('file-count').textContent = String(tracked.length)
  showFiles()
  showScope()
  controls()
  if (!tracked.length) message(active, 'No tracked files in this repository.')
} catch (error) {
  message(active, errorText(error), true)
}
