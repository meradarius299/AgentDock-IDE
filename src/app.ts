export {}

type ProposalResult = { id: string | null; diff: string; added: number; removed: number }
type Source = { content: string }
type Project = { root: string; version: string; files: string[] }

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
  reviewEdit.disabled = busy || !selected || editor.value === original
  for (const button of files.querySelectorAll('button')) button.disabled = busy
}

function showPatch(result?: ProposalResult) {
  proposal = result?.id
  stats.textContent = result?.id ? '+' + result.added + ' / −' + result.removed : ''
  patch.replaceChildren()
  if (!result?.diff) {
    patch.textContent = result ? 'No changes proposed.' : 'Generate a proposal or review an edit to see the diff.'
  } else {
    for (const line of result.diff.split('\n')) {
      const row = document.createElement('span')
      if (line.startsWith('+')) row.className = 'addition'
      if (line.startsWith('-')) row.className = 'deletion'
      if (line.startsWith('@@')) row.className = 'hunk'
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

function showFiles() {
  const query = filter.value.toLowerCase()
  files.replaceChildren()
  for (const file of tracked.filter(file => file.toLowerCase().includes(query))) {
    const button = document.createElement('button')
    button.textContent = file
    button.title = file
    button.disabled = busy
    button.setAttribute('aria-current', String(file === selected))
    button.onclick = () => operation(async () => {
      if (editor.value !== original && selected && !confirm('Discard the unsaved editor text?')) return
      const result = await request<Source>('source?file=' + encodeURIComponent(file))
      selected = file
      original = result.content
      editor.value = original
      fileName.textContent = file
      fileName.title = file
      showPatch()
      showFiles()
      message('')
    })
    files.append(button)
  }
}

filter.oninput = showFiles
editor.oninput = () => showPatch()
provider.onchange = () => {
  modelRequest += 1
  model.value = ''
  models.replaceChildren()
}
refresh.onclick = async () => {
  const attempt = ++modelRequest
  try {
    const result = await request<{ models: string[] }>('models?provider=' + encodeURIComponent(provider.value))
    if (attempt !== modelRequest) return
    models.replaceChildren(...result.models.map(value => Object.assign(document.createElement('option'), { value })))
    if (!model.value && result.models.length) model.value = result.models[0]
    message(result.models.length ? 'Models loaded.' : 'No models found on the local server.')
  } catch (error) {
    if (attempt === modelRequest) message(error instanceof Error ? error.message : String(error), true)
  }
}

byId('task-form').onsubmit = event => {
  event.preventDefault()
  operation(async () => {
    if (editor.value !== original && !confirm('Generate a proposal from the saved file on disk?')) return
    message('Waiting for the local model…')
    showPatch()
    showPatch(await request<ProposalResult>('propose', { file: selected, provider: provider.value, model: model.value, task: task.value }))
    message(proposal ? 'Review the diff before applying.' : 'The model returned the same content.')
  })
}

reviewEdit.onclick = () => operation(async () => {
  showPatch(await request<ProposalResult>('propose', { file: selected, replacement: editor.value }))
  message(proposal ? 'Review the diff before applying.' : 'The edited text matches the file on disk.')
})

apply.onclick = () => operation(async () => {
  const result = await request<Source>('apply', { id: proposal })
  original = result.content
  editor.value = original
  showPatch()
  message('Changes applied to the working tree.')
})

try {
  const info = await request<Project>('project')
  tracked = info.files
  project.textContent = info.root.split(/[\\/]/).at(-1) ?? info.root
  project.title = info.root
  version.textContent = 'v' + info.version
  showFiles()
  if (!tracked.length) message('No tracked files in this repository.')
} catch (error) {
  message(error instanceof Error ? error.message : String(error), true)
}
