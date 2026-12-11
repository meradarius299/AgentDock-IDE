export {}

type ProposalResult = { id: string | null; diff: string; added: number; removed: number }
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
const patch = byId('diff')
const stats = byId('diff-stats')
const provider = byId<HTMLSelectElement>('provider')
const model = byId<HTMLInputElement>('model')
const models = byId('models')
const refresh = byId<HTMLButtonElement>('refresh')
const task = byId<HTMLTextAreaElement>('task')
const propose = byId<HTMLButtonElement>('propose')
const status = byId('status')
let tracked: string[] = []
let selected: string | undefined
let proposal: string | null | undefined
let original: string | undefined
let busy = false
let modelRequest = 0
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

function syncModel() {
  const providerName = provider.selectedOptions[0].text
  byId('agent-model').textContent = model.value.trim() || providerName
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

function message(text: string, error = false) {
  status.textContent = text
  status.dataset.error = String(error)
}

function controls() {
  editor.disabled = busy || !selected
  propose.disabled = busy || !selected
  apply.disabled = busy || !proposal
  discard.disabled = busy || !proposal
  byId('edit-state').hidden = !selected || editor.value === original
  byId('agent-state').textContent = busy ? 'Working' : proposal ? 'Review' : 'Ready'
  reviewEdit.disabled = busy || !selected || editor.value === original
  for (const button of files.querySelectorAll('button')) button.disabled = busy
}

function showPatch(result?: ProposalResult) {
  proposal = result?.id
  byId('review-count').hidden = !proposal
  byId('pending-count').textContent = proposal ? '1' : '0'
  byId('diff-file').textContent = selected ?? 'No file selected'
  stats.textContent = result?.id ? '+' + result.added + ' / −' + result.removed : ''
  patch.replaceChildren()
  if (!result?.diff) {
    const empty = document.createElement('span')
    empty.textContent = result ? 'No changes proposed.' : 'Generate a proposal or review an edit to see the diff.'
    patch.append(empty)
  } else {
    let inHunk = false
    for (const line of result.diff.replace(/\n$/, '').split('\n')) {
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
      patch.append(row)
    }
  }
  controls()
}

async function operation(run: () => Promise<void>) {
  if (busy) return
  busy = true
  controls()
  try { await run() } catch (error) { message(error instanceof Error ? error.message : String(error), true) }
  finally { busy = false; controls() }
}

function fileRow(file: string, shortName: boolean) {
  const button = document.createElement('button')
  button.className = 'tree-file'
  button.type = 'button'
  button.title = file
  button.disabled = busy
  button.setAttribute('aria-current', String(file === selected))

  const icon = document.createElement('span')
  icon.className = 'icon icon-file'
  icon.setAttribute('aria-hidden', 'true')
  const label = document.createElement('span')
  label.textContent = shortName ? file.slice(file.lastIndexOf('/') + 1) : file
  button.append(icon, label)
  button.onclick = () => operation(async () => {
    if (editor.value !== original && selected && !confirm('Discard the unsaved editor text?')) return
    const result = await request<Source>('source?file=' + encodeURIComponent(file))
    selected = file
    editor.value = result.content
    original = editor.value
    editor.hidden = false
    editorEmpty.hidden = true
    fileName.textContent = file
    fileName.title = file
    byId('scope-file').textContent = file
    byId('status-file').textContent = file
    for (const row of files.querySelectorAll('button')) {
      row.setAttribute('aria-current', String(row === button))
    }
    showPatch()
    selectView(false)
    message('')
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
editor.oninput = () => showPatch()
model.oninput = syncModel
task.onkeydown = event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !propose.disabled) {
    event.preventDefault()
    taskForm.requestSubmit()
  }
}
provider.onchange = () => {
  modelRequest += 1
  model.value = ''
  models.replaceChildren()
  syncModel()
}
refresh.onclick = async () => {
  const attempt = ++modelRequest
  try {
    const result = await request<{ models: string[] }>('models?provider=' + encodeURIComponent(provider.value))
    if (attempt !== modelRequest) return
    models.replaceChildren(...result.models.map(value => Object.assign(document.createElement('option'), { value })))
    if (!model.value && result.models.length) model.value = result.models[0]
    syncModel()
    message(result.models.length ? 'Models loaded.' : 'No models found on the local server.')
  } catch (error) {
    if (attempt === modelRequest) message(error instanceof Error ? error.message : String(error), true)
  }
}

taskForm.onsubmit = event => {
  event.preventDefault()
  operation(async () => {
    if (editor.value !== original && !confirm('Generate a proposal from the saved file on disk?')) return
    message('Waiting for the local model…')
    showPatch()
    showPatch(await request<ProposalResult>('propose', { file: selected, provider: provider.value, model: model.value, task: task.value }))
    if (proposal) selectView(true)
    message(proposal ? 'Review the diff before applying.' : 'The model returned the same content.')
  })
}

reviewEdit.onclick = () => operation(async () => {
  showPatch(await request<ProposalResult>('propose', { file: selected, replacement: editor.value }))
  if (proposal) selectView(true)
  message(proposal ? 'Review the diff before applying.' : 'The edited text matches the file on disk.')
})

discard.onclick = () => {
  showPatch()
  selectView(false)
  message('Proposal discarded.')
}

apply.onclick = () => operation(async () => {
  const result = await request<Source>('apply', { id: proposal })
  editor.value = result.content
  original = editor.value
  showPatch()
  selectView(false)
  message('Changes applied to the working tree.')
})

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
  if (!tracked.length) message('No tracked files in this repository.')
} catch (error) {
  message(error instanceof Error ? error.message : String(error), true)
}
