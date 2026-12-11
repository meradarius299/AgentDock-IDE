const byId = id => document.getElementById(id)
const project = byId('project')
const version = byId('version')
const files = byId('files')
const filter = byId('filter')
const fileName = byId('file-name')
const editor = byId('editor')
const reviewEdit = byId('review-edit')
const apply = byId('apply')
const patch = byId('diff')
const provider = byId('provider')
const model = byId('model')
const models = byId('models')
const refresh = byId('refresh')
const task = byId('task')
const propose = byId('propose')
const status = byId('status')
let tracked = []
let selected
let proposal
let original
let busy = false
let modelRequest = 0

async function request(path, data) {
  const options = data === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  }
  const response = await fetch('/api/' + path, options)
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

function message(text, error = false) {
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

function showPatch(result) {
  proposal = result?.id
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

async function operation(run) {
  if (busy) return
  busy = true
  controls()
  try { await run() } catch (error) { message(error.message, true) }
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
      const result = await request('source?file=' + encodeURIComponent(file))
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
    const result = await request('models?provider=' + encodeURIComponent(provider.value))
    if (attempt !== modelRequest) return
    models.replaceChildren(...result.models.map(value => Object.assign(document.createElement('option'), { value })))
    if (!model.value && result.models.length) model.value = result.models[0]
    message(result.models.length ? 'Models loaded.' : 'No models found on the local server.')
  } catch (error) {
    if (attempt === modelRequest) message(error.message, true)
  }
}

byId('task-form').onsubmit = event => {
  event.preventDefault()
  operation(async () => {
    if (editor.value !== original && !confirm('Generate a proposal from the saved file on disk?')) return
    message('Waiting for the local model…')
    showPatch()
    showPatch(await request('propose', { file: selected, provider: provider.value, model: model.value, task: task.value }))
    message(proposal ? 'Review the diff before applying.' : 'The model returned the same content.')
  })
}

reviewEdit.onclick = () => operation(async () => {
  showPatch(await request('propose', { file: selected, replacement: editor.value }))
  message(proposal ? 'Review the diff before applying.' : 'The edited text matches the file on disk.')
})

apply.onclick = () => operation(async () => {
  const result = await request('apply', { id: proposal })
  original = result.content
  editor.value = original
  showPatch()
  message('Changes applied to the working tree.')
})

try {
  const info = await request('project')
  tracked = info.files
  project.textContent = info.root.split(/[\\/]/).at(-1)
  project.title = info.root
  version.textContent = 'v' + info.version
  showFiles()
  if (!tracked.length) message('No tracked files in this repository.')
} catch (error) {
  message(error.message, true)
}
