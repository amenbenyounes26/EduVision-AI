// AI Pedagogical Assistant: conversations, attachments, streamed answers with their real sources.
import { html, useState, useEffect, useRef, api, go, useData, courses, hasKey, courseById, fmtWhen, uploadFile, plural, ONLINE } from '../core.js';
import { Icon, Button, Empty, Skeleton, Failed, CourseSelect, openMenu, openModal, promptText, confirm, attempt, toast, copyText, pickFiles, SearchBox, Toggle, DropArea, CourseTag, cx } from '../ui.js';
import { DOC_TYPES, openDocument } from '../library.js';
import { Markdown } from '../markdown.js';

export const flush = true;
const TASKS = [['summarize', 'Résumer', 'list-collapse'], ['notes', 'Fiche de révision', 'notebook-pen'], ['simplify', 'Simplifier', 'lightbulb'], ['examples', 'Exemples', 'shapes'], ['exercises', 'Exercices', 'pencil-ruler'], ['quiz', 'Quiz', 'list-checks'], ['plan', 'Plan de révision', 'calendar-range']];
const ICONS = { document: 'file-text', capture: 'scan-text', recording: 'audio-lines' };
const GROUND = { course: ['book-open-check', 'D’après vos supports de cours'], mixed: ['blend', 'Vos supports de cours et des connaissances générales'], general: ['globe', 'Connaissances générales, hors de votre cours'], none: ['file-search', 'Aucun passage de vos supports ne confirme ceci'] };
const openSource = (s) => (s.type === 'document' ? openDocument(s.id) : go(`${s.type === 'capture' ? 'capture' : 'recordings'}/${s.id}`));

function Sources({ list, chosen }) {
  const [open, setOpen] = useState(false), box = useRef();
  useEffect(() => { if (chosen) { setOpen(true); setTimeout(() => box.current?.querySelector(`[data-n="${chosen.n}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 40); } }, [chosen]);
  return html`<div class="sources" ref=${box}><button type="button" class="row small" aria-expanded=${open} onClick=${() => setOpen(!open)}><${Icon} name=${open ? 'chevron-down' : 'chevron-right'} size=${15} />${plural(list.length, 'source')}</button>
    ${open && list.map((s) => html`<button type="button" key=${s.n} data-n=${s.n} class=${cx('source', chosen?.n === s.n && 'on')} onClick=${() => openSource(s)}><span class="cite">${s.n}</span><span class="grow"><strong class="clip"><${Icon} name=${ICONS[s.type]} size=${14} /> ${s.title}${s.location ? `, ${s.location}` : ''}</strong><span class="two-lines small muted">${s.excerpt}</span></span></button>`)}</div>`;
}

function Message({ m, last, streaming, regenerate }) {
  const [chosen, setChosen] = useState(null);
  if (m.role === 'user') return html`<div class="msg user"><div class="bubble" dir="auto">${m.content}</div>${m.attachments?.length > 0 && html`<div class="row wrap end">${m.attachments.map((a) => html`<button type="button" class="chip" key=${a.type + a.id} onClick=${() => openSource(a)}><${Icon} name=${ICONS[a.type]} size=${14} /><span class="clip">${a.title}</span></button>`)}</div>`}</div>`;
  const ground = m.grounding && GROUND[m.grounding];
  return html`<div class="msg answer">${m.error ? html`<div class="notice error"><${Icon} name="circle-alert" /><span class="grow">${m.error}</span></div>` : m.content ? html`<${Markdown} text=${m.content} sources=${m.sources || []} onCite=${(n) => setChosen({ n })} />` : html`<div class="thinking"><span class="spinner" />${m.count === undefined ? 'Recherche dans vos supports' : m.count ? `Lecture de ${plural(m.count, 'passage')}` : 'Rien trouvé dans vos supports, réponse générale'}</div>`}
    ${ground && html`<div class=${cx('ground', m.grounding)}><${Icon} name=${ground[0]} size=${14} />${ground[1]}</div>`}${m.sources?.length > 0 && html`<${Sources} list=${m.sources} chosen=${chosen} />`}
    ${!streaming && html`<div class="row msg-tools">${m.content && html`<${Button} size="small" kind="ghost" icon="copy" tip="Copier" onClick=${() => copyText(m.content)} />`}${last && html`<${Button} size="small" kind="ghost" icon="rotate-cw" tip="Répondre à nouveau" onClick=${regenerate} />`}</div>`}</div>`;
}

function pickMaterials(chosen, add) {
  openModal(({ close }) => {
    const [items, setItems] = useState(null), [error, setError] = useState(null), [query, setQuery] = useState('');
    useEffect(() => { Promise.all([api.get('documents'), api.get('captures'), api.get('recordings')]).then(([d, c, r]) => setItems([...d.documents.filter((x) => x.status === 'ready').map((x) => ({ type: 'document', ...x })), ...c.captures.filter((x) => x.text).map((x) => ({ type: 'capture', ...x })), ...r.recordings.filter((x) => x.status === 'ready').map((x) => ({ type: 'recording', ...x }))].map(({ type, id, title, subject_id }) => ({ type, id, title, subject_id }))), setError); }, []);
    if (error) return html`<${Failed} error=${error} />`;
    const shown = (items || []).filter((x) => x.title.toLowerCase().includes(query.toLowerCase())).slice(0, 80);
    return html`<div class="modal-body"><${SearchBox} value=${query} onValue=${setQuery} placeholder="Rechercher par nom" />${!items ? html`<${Skeleton} rows=${4} />` : shown.length ? html`<div class="list pick-list">${shown.map((x) => html`<button type="button" class="item" key=${x.type + x.id} disabled=${chosen.some((a) => a.type === x.type && a.id === x.id)} onClick=${() => { add({ type: x.type, id: x.id, title: x.title }); close(); }}><span class="item-icon"><${Icon} name=${ICONS[x.type]} /></span><strong class="grow clip">${x.title}</strong><${CourseTag} id=${x.subject_id} /></button>`)}</div>` : html`<${Empty} icon="search-x" title="Rien à joindre" text="Vous pouvez joindre des documents, des tableaux lus et des enregistrements transcrits." />`}</div>`;
  }, { title: 'Joindre depuis votre bibliothèque' });
}

export default function Assistant({ id, query }) {
  courses.use();
  const keyReady = hasKey.use(), [subject, setSubject] = useState(query.course ? Number(query.course) : null), [text, setText] = useState(''), [attached, setAttached] = useState([]), [strict, setStrict] = useState(false), [messages, setMessages] = useState([]), [conv, setConv] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState(null), [reading, setReading] = useState(false);
  const from = useData('conversations' + (subject ? `?subject_id=${subject}` : ''), ['conversations']), stop = useRef(), live = useRef(null), box = useRef(), input = useRef(), stick = useRef(true);
  const [filter, setFilter] = useState(''), [side, setSide] = useState(innerWidth > 1000);

  useEffect(() => {
    if (id && Number(id) === live.current) return undefined;       // the conversation we are streaming into
    stop.current?.abort();
    live.current = id ? Number(id) : null; setMessages([]); setConv(null); setError(null);
    if (!id) return undefined;
    let current = true;
    setReading(true);
    api.get('conversations/' + id).then((c) => { if (current) { setConv(c); setMessages(c.messages); setSubject(c.subject_id); stick.current = true; } }, (e) => current && setError(e)).finally(() => current && setReading(false));
    return () => { current = false; };
  }, [id]);
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => { if (query.course) setSubject(Number(query.course)); }, [query.course]);
  useEffect(() => {
    if (!query.attach) return;
    const [type, item] = query.attach.split(':');
    attempt(async () => { const x = await api.get(`${{ document: 'documents', capture: 'captures', recording: 'recordings' }[type]}/${item}`); setAttached([{ type, id: x.id, title: x.title }]); input.current?.focus(); });
  }, [query.attach]);
  useEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [messages]);
  useEffect(() => { const el = input.current; if (el) { el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 190) + 'px'; } }, [text]);

  const change = (fn) => setMessages((l) => [...l.slice(0, -1), fn(l.at(-1))]);
  async function ask({ question, task, regenerate }) {
    if (busy) return;
    const files = attached;
    setBusy(true); stick.current = true;
    if (regenerate) setMessages((l) => { const n = [...l]; while (n.at(-1)?.role === 'assistant') n.pop(); return [...n, { role: 'assistant', content: '' }]; });
    else { setMessages((l) => [...l, { role: 'user', content: question, attachments: files }, { role: 'assistant', content: '' }]); setText(''); setAttached([]); }
    const control = new AbortController(); stop.current = control;
    try {
      let target = live.current;
      if (!target) { target = (await api.post('conversations', { subject_id: subject })).id; live.current = target; go('assistant/' + target); }
      const response = await api.post(`conversations/${target}/ask`, { question, subject_id: subject, attachments: files, task, strict, regenerate }, { stream: true, signal: control.signal });
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let rest = '', ended = false;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        rest += value;
        const lines = rest.split('\n'); rest = lines.pop();
        lines.filter(Boolean).map((l) => JSON.parse(l)).forEach((e) => {
          if (e.type === 'sources') change((m) => ({ ...m, count: e.count }));
          if (e.type === 'piece') change((m) => ({ ...m, content: m.content + e.text }));
          if (e.type === 'done') { ended = true; change((m) => ({ ...m, ...e, role: 'assistant' })); }
          if (e.type === 'error') { ended = true; change((m) => ({ ...m, error: e.message })); }
        });
      }
      if (!ended) throw new Error('La réponse a été interrompue');
    } catch (e) {
      if (e.name === 'AbortError') change((m) => (m?.role === 'assistant' ? { ...m, content: (m.content || '') + '\n\n*Arrêté.*' } : m)); else change((m) => ({ ...m, role: 'assistant', error: e.message }));
    }
    stop.current = null; setBusy(false); from.reload();
  }
  const send = (task, label) => { const question = text.trim() || (task && (attached.length ? `${label}: ${attached.map((a) => a.title).join(', ')}` : subject && `${label}: ${courseById(subject)?.name}`)); if (question) ask({ question, task }); else { toast.info('Écrivez d’abord un sujet, joignez un document ou choisissez un cours'); input.current.focus(); } };
  const attachFiles = async (files) => { for (const f of files) await attempt(async () => { const { id: doc } = await uploadFile('documents', f, { subject_id: subject }); setAttached((l) => [...l, { type: 'document', id: doc, title: f.name.replace(/\.[^.]+$/, '') }]); }); };
  const fresh = () => { live.current = null; setMessages([]); setConv(null); go('assistant'); input.current?.focus(); };
  const convMenu = (e, c) => openMenu(e, [{ label: 'Renommer', icon: 'pencil', run: () => promptText({ title: 'Renommer la conversation', label: 'Nom', value: c.title, save: (title) => api.patch('conversations/' + c.id, { title }) }) }, { label: 'Effacer les messages', icon: 'eraser', run: async () => { if (await confirm({ title: 'Effacer cette conversation ?', text: 'Tous ses messages seront supprimés.', action: 'Effacer' }) && await attempt(() => api.del(`conversations/${c.id}/messages`)) && c.id === Number(id)) setMessages([]); } }, null, { label: 'Supprimer', icon: 'trash-2', danger: true, run: async () => { if (await confirm({ title: `Supprimer “${c.title}” ?`, text: 'Cette action est définitive.' }) && await attempt(() => api.del('conversations/' + c.id)) && c.id === Number(id)) fresh(); } }]);
  const list = (from.data?.conversations || []).filter((c) => c.title.toLowerCase().includes(filter.toLowerCase()));
  return html`<${DropArea} class=${cx('assistant', side && 'with-side')} onFiles=${attachFiles} label="Déposez pour joindre à votre question">
    ${side && html`<aside class="card conversations"><div class="row"><${Button} kind="primary" icon="square-pen" class="grow" onClick=${fresh}>Nouvelle conversation<//></div>${(from.data?.conversations.length || 0) > 6 && html`<${SearchBox} value=${filter} onValue=${setFilter} placeholder="Rechercher" />`}
      <div class="list">${list.map((c) => html`<div class=${cx('item conv', c.id === Number(id) && 'on')} key=${c.id} onContextMenu=${(e) => convMenu(e, c)}><a class="grow" href=${'#/assistant/' + c.id}><strong class="clip">${c.title}</strong><span class="sub num">${fmtWhen(c.updated_at)}</span></a><${Button} size="small" kind="ghost" icon="ellipsis" tip="Plus" onClick=${(e) => convMenu(e, c)} /></div>`)}${from.data && !list.length && html`<p class="muted small pad-text">${filter ? 'Aucun résultat.' : 'Vos conversations sont conservées ici.'}</p>`}</div></aside>`}
    <section class="chat"><header class="row chat-head"><${Button} kind="ghost" icon=${side ? 'panel-left-close' : 'panel-left-open'} tip="Conversations" onClick=${() => setSide(!side)} /><strong class="grow clip">${conv?.title || (messages.length ? 'Nouvelle conversation' : '')}</strong><${CourseSelect} class="fit" value=${subject} none="Tous les cours" onChange=${setSubject} /></header>
      <div class="messages" ref=${box} onScroll=${(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}><div class="thread">
        ${error ? html`<${Failed} error=${error} retry=${fresh} />` : reading ? html`<${Skeleton} rows=${3} height=${90} />` : messages.length ? messages.map((m, i) => html`<${Message} key=${i} m=${m} last=${i === messages.length - 1} streaming=${busy && i === messages.length - 1} regenerate=${() => ask({ regenerate: true })} />`)
          : html`<div class="welcome"><h2>Que voulez-vous comprendre ?</h2><p class="muted">Les réponses s’appuient d’abord sur vos documents, tableaux et enregistrements, et indiquent la source de chaque affirmation.</p>
            ${from.data?.suggestions?.length > 0 && html`<div class="suggestions">${from.data.suggestions.map((s) => html`<button type="button" class="card" key=${s} disabled=${!keyReady} onClick=${() => ask({ question: s })}>${s}</button>`)}</div>`}</div>`}</div></div>
      <div class="composer card">${!keyReady && html`<div class="notice warn"><${Icon} name="key-round" /><span>L’assistant a besoin d’une clé d’IA. <a href="#/settings/ai">Ajoutez-la dans les paramètres</a></span></div>`}
        ${attached.length > 0 && html`<div class="row wrap">${attached.map((a) => html`<span class="chip" key=${a.type + a.id}><${Icon} name=${ICONS[a.type]} size=${14} /><span class="clip">${a.title}</span><button class="plain" aria-label="Retirer" onClick=${() => setAttached(attached.filter((x) => x !== a))}><${Icon} name="x" size=${14} /></button></span>`)}</div>`}
        <textarea ref=${input} rows="1" dir="auto" aria-label="Votre question" placeholder=${subject ? `Question sur ${courseById(subject)?.name || 'ce cours'}` : 'Posez une question'} value=${text} onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (text.trim() && keyReady) send(); } }} />
        <div class="row"><${Button} kind="ghost" icon="paperclip" tip="Joindre" onClick=${(e) => openMenu(e, [{ label: 'Depuis votre bibliothèque', icon: 'folder', run: () => pickMaterials(attached, (a) => setAttached((l) => [...l, a])) }, { label: `Depuis ${ONLINE ? 'votre' : 'cet'} ordinateur`, icon: 'upload', run: async () => attachFiles(await pickFiles(DOC_TYPES)) }])} />
          <button type="button" class="btn ghost small" disabled=${!keyReady || busy} onClick=${(e) => openMenu(e, TASKS.map(([task, label, icon]) => ({ label, icon, run: () => send(task, label) })))}><${Icon} name="wand-sparkles" size=${15} /><span>Créer</span></button>
          <span class="row small muted strict" data-tip="Refuse de répondre quand vos supports ne contiennent pas la réponse"><${Toggle} label="Uniquement mes supports" value=${strict} onChange=${setStrict} />Uniquement mes supports</span><span class="grow" />
          ${busy ? html`<${Button} icon="square" tip="Arrêter" onClick=${() => stop.current?.abort()} />` : html`<${Button} kind="primary" icon="arrow-up" tip="Envoyer" disabled=${!text.trim() || !keyReady} onClick=${() => send()} />`}</div></div></section><//>`;
}
