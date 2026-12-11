export {}

type FileDiff = { file: string; diff: string; added: number; removed: number }
type Proposal = { id: string; files: FileDiff[]; manualText?: string }
type ProposalResult = { id: string | null; files: FileDiff[] }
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
  modelRequest: number
  proposal?: Proposal
}
type Source = { content: string }
type Project = { root: string; version: string; files: string[] }
type FileTree = { folders: Map<string, FileTree>; files: string[] }

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error('Missing element: ' + id)
  return element as T
}

const project = byId('project')
const version = byId('version')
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
let proposal: string | null | undefined
let original: string | undefined
let editorBusy = false
let active = createAgent('Local assistant')
const agents = [active]
const openFolders = new Set<string>()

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

setTheme(localStorage.getItem('agentdock-theme') === 'dark')
theme.onclick = () => {
  const dark = document.documentElement.dataset.theme !== 'dark'
  setTheme(dark)
  localStorage.setItem('agentdock-theme', dark ? 'dark' : 'light')
}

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
    state.textContent = agent.running ? 'Working' : count ? count + ' to review' : agent.error ? 'Error' : 'Ready'
    row.append(avatar, label, state)
    row.onclick = () => selectAgent(agent)
    return row
  })
  const focusIndex = [...list.children].indexOf(document.activeElement as Element)
  list.replaceChildren(...rows)
  rows[focusIndex]?.focus()
  byId('pending-count').textContent = String(agents.filter(agent => agent.proposal).length)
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
    editor.value = result.content
    original = editor.value
    editor.hidden = false
    editorEmpty.hidden = true
    fileName.textContent = file
    fileName.title = file
    byId('status-file').textContent = file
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
editor.oninput = controls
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
}
provider.onchange = () => {
  active.provider = provider.value
  active.modelRequest += 1
  active.model = ''
  active.models = []
  model.value = ''
  showModelOptions(active)
  showAgents()
}
task.oninput = () => { active.task = task.value }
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
  agent.modelRequest += 1
  message(agent, 'Waiting for the local model…')
  showScope()
  showAgents()
  controls()
  try {
    const result = await request<ProposalResult>('agent-proposal', {
      files: scope, provider: agent.provider, model: agent.model, task: agent.task,
    })
    if (result.id) agent.proposal = { id: result.id, files: result.files }
    message(agent, agent.proposal ? 'Review the diff before accepting.' : 'The model returned no changes.')
    if (agent === active && agent.proposal) selectView(true)
  } catch (error) {
    message(agent, errorText(error), true)
  } finally {
    agent.running = false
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
    const result = await request<ManualResult>('propose', { file, replacement })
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
      editor.value = applied.content
      original = editor.value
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

selectAgent(active)

try {
  const info = await request<Project>('project')
  tracked = info.files
  project.textContent = info.root.split(/[\\/]/).at(-1) ?? info.root
  project.title = info.root
  byId('project-name').textContent = project.textContent
  const path = byId('project-path')
  path.textContent = info.root
  path.title = info.root
  byId('project-initial').textContent = project.textContent.slice(0, 2).toUpperCase()
  byId('file-count').textContent = String(tracked.length)
  version.textContent = 'v' + info.version
  showFiles()
  showScope()
  controls()
  if (!tracked.length) message(active, 'No tracked files in this repository.')
} catch (error) {
  message(active, errorText(error), true)
}
