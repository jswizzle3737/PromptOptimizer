import {
  MAX_FILES, MAX_BYTES, localSnapshot, githubSnapshot, repositoryName, readSource,
  relatedPaths, rankedPaths, composeBundle
} from '../shared/repo-context.js';

const tasks = {
  review: 'Review the selected files for correctness. Rank findings by impact, cite the relevant code and suggest a regression test for each issue.',
  debug: 'Trace the problem through the selected files. Identify the root cause, propose a minimal fix and show how to verify it.',
  tests: 'Write deterministic tests for the selected code. Cover typical inputs, boundaries and failures using the existing test conventions.',
  explain: 'Explain how the selected files work together. Trace the data flow and identify any missing context.'
};

export function mountRepoContext({ draft, result, optimize, onCopy }) {
  const el = id => document.getElementById('repo-' + id);
  const dialog = el('dialog');
  const selected = new Map();
  let snapshot, controller, reading, matches, shown, related;
  const status = message => { el('status').textContent = message; };

  // Keep file data out of the draft, provider request, session, history and sync.
  function refresh() {
    el('button').textContent = selected.size ? 'Code · ' + selected.size : 'Code context';
    el('result').hidden = !selected.size || !result().trim();
    el('result').textContent = 'Review with ' + selected.size + (selected.size === 1 ? ' file' : ' files');
  }

  function reset() {
    controller?.abort();
    snapshot = controller = reading = matches = related = null;
    selected.clear();
    for (const id of ['list', 'selected', 'source', 'text', 'summary']) el(id).replaceChildren();
    el('folder').value = el('search').value = '';
    el('github').reset();
    el('patch').checked = false;
    el('load').disabled = false;
    el('workspace').hidden = true;
    el('sources').hidden = false;
    status('');
    refresh();
  }

  function summary() {
    const rewrite = result().trim();
    const prompt = rewrite || draft.value.trim();
    const bundle = selected.size ? composeBundle({
      prompt, selected, label: snapshot.label, patch: el('patch').checked, budget: Number(el('budget').value)
    }) : null;
    const details = [
      rewrite ? 'Current result' : prompt ? 'Draft' : 'Add a task to start',
      bundle ? '≈' + bundle.tokens.toLocaleString() + ' tokens' : 'Select up to ' + MAX_FILES + ' files',
      bundle?.redacted && 'Possible secrets redacted',
      bundle?.over && 'Over limit. Remove files or raise the limit.'
    ].filter(Boolean).join(' · ');
    el('summary').textContent = details;
    el('optimize').disabled = !!reading || !draft.value.trim();
    el('review').disabled = !!reading || !prompt || !bundle;
    refresh();
    return { bundle, details };
  }

  function preview() {
    const { bundle, details } = summary();
    if (el('review').disabled) return;
    status('');
    el('picker').hidden = true;
    el('preview').hidden = false;
    el('description').textContent = details;
    el('text').textContent = bundle.text;
    el('text').scrollTop = 0;
    el('copy').disabled = bundle.over;
    dialog.scrollTop = 0;
    el('text').focus();
  }

  async function toggle(path) {
    if (reading) return;
    status('');
    if (selected.delete(path)) return render();
    if (selected.size >= MAX_FILES) return status('Remove a file before adding another.');
    const source = snapshot;
    reading = path;
    el('list').inert = el('selected').inert = true;
    el('review').disabled = el('optimize').disabled = true;
    status('Reading ' + path + '…');
    try {
      const file = await readSource(source, path);
      if (source !== snapshot) return;
      selected.set(path, file);
      status('');
    } catch (error) {
      if (source === snapshot) status(error.message);
    } finally {
      if (source === snapshot) {
        reading = null;
        render();
      }
    }
  }

  function row(path, hint) {
    const button = document.createElement('button');
    button.className = 'repo-path';
    button.type = 'button';
    const label = document.createElement('span');
    label.textContent = path;
    const action = document.createElement('small');
    action.textContent = hint;
    button.append(label, action);
    button.onclick = () => toggle(path);
    return button;
  }

  function more() {
    const list = el('list');
    for (const { path, related, score } of matches.slice(shown, shown + 50)) {
      list.append(row(path, related ? '+ Import' : score ? '+ Match' : '+ Add'));
      shown++;
    }
    if (shown < matches.length) {
      const next = document.createElement('button');
      next.type = 'button';
      next.className = 'pc-linkbtn';
      next.textContent = 'Show more';
      next.onclick = () => { next.remove(); more(); };
      list.append(next);
    }
  }

  function render() {
    if (!snapshot) return;
    el('list').inert = el('selected').inert = !!reading;
    related = relatedPaths(selected, snapshot.entries);
    el('selected').replaceChildren(...[...selected.keys()].map(path => row(path, 'Remove')));
    filter();
    summary();
  }

  function filter() {
    if (!snapshot) return;
    matches = rankedPaths(snapshot.entries, draft.value, related, el('search').value)
      .filter(item => !selected.has(item.path));
    el('count').textContent = matches.length + ' available · ' + selected.size + ' selected';
    shown = 0;
    el('list').replaceChildren();
    more();
  }

  function use(source) {
    if (!source.entries.size) {
      reset();
      return status('No supported source files up to ' + MAX_BYTES / 1024 + ' KiB found.');
    }
    snapshot = source;
    el('source').textContent = source.label;
    el('sources').hidden = true;
    el('workspace').hidden = false;
    status('');
    render();
    el('search').focus();
  }

  el('open').onclick = () => el('folder').click();
  el('folder').onchange = event => {
    if (!event.target.files.length) return;
    const source = localSnapshot(event.target.files);
    reset();
    use(source);
  };
  el('github').onsubmit = async event => {
    event.preventDefault();
    if (el('load').disabled) return;
    const request = new AbortController();
    controller = request;
    el('load').disabled = true;
    try {
      const name = repositoryName(el('name').value);
      const ref = el('ref').value;
      status('Loading public repository…');
      const allowed = await chrome.permissions.request({ origins: ['https://api.github.com/*'] });
      if (request.signal.aborted) return;
      if (!allowed) throw Error('GitHub access declined. You can open a local folder.');
      const source = await githubSnapshot(name, ref, request.signal);
      if (!request.signal.aborted) use(source);
    } catch (error) {
      if (!request.signal.aborted) status(error.message);
    } finally {
      if (!request.signal.aborted) el('load').disabled = false;
    }
  };

  function picker() {
    el('text').textContent = '';
    el('picker').hidden = false;
    el('preview').hidden = true;
    dialog.scrollTop = 0;
    status('');
    render();
  }

  el('button').onclick = () => { dialog.showModal(); picker(); };
  el('result').onclick = () => { dialog.showModal(); picker(); preview(); };
  el('close').onclick = () => dialog.close();
  dialog.onclose = () => {
    el('text').textContent = '';
    if (!snapshot) reset();
  };
  el('clear').onclick = reset;
  el('back').onclick = picker;
  el('search').oninput = filter;
  el('budget').onchange = el('patch').onchange = summary;
  el('add').onclick = () => {
    const task = tasks[el('task').value];
    if (!draft.value.includes(task)) {
      draft.value = [draft.value.trim(), task].filter(Boolean).join('\n\n');
      draft.dispatchEvent(new Event('input', { bubbles: true }));
    }
    dialog.close();
    draft.focus();
  };
  el('optimize').onclick = () => { dialog.close(); optimize('technical'); };
  el('review').onclick = preview;
  el('copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(el('text').textContent);
      dialog.close();
      onCopy();
    } catch {
      status('Clipboard blocked. Select and copy the preview manually.');
    }
  };
  return { reset, refresh };
}
