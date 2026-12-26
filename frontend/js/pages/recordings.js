// Lecture recordings: library, player, transcript, moments and summary.
import { html, useState, useEffect, useRef, api, go, useData, onEvent, fmtDuration, fmtWhen, fmtSize, clamp, plural, ONLINE } from '../core.js';
import { Icon, Button, ActionButton, Load, Empty, Skeleton, Segmented, SearchBox, DropArea, pickFiles, CourseSelect, ClassHint, Status, Mark, Progress, attempt, copyText, download, cx, isBusy, openMenu } from '../ui.js';
import { RecordingCard, recordingMenu, uploadLectures, openDocument, MEDIA_TYPES, DOC_KINDS } from '../library.js';
import { Markdown } from '../markdown.js';
import { openVoice } from '../voice.js';

function useProgress() {
  const [state, set] = useState({});
  useEffect(() => onEvent((e) => e.type === 'progress' && e.target === 'recording' && set((s) => ({ ...s, [e.id]: e.percent }))), []);
  return state;
}

function Library({ query }) {
  const from = useData('recordings', ['recordings', 'courses']), [kind, setKind] = useState('all'), [search, setSearch] = useState(''), percent = useProgress();
  const add = async () => { const files = await pickFiles(MEDIA_TYPES); if (files.length) uploadLectures(files); };
  return html`<${DropArea} onFiles=${uploadLectures} label="Déposez des cours audio ou vidéo"><div class="toolbar"><${SearchBox} value=${search} onValue=${setSearch} placeholder="Rechercher par nom" /><${Segmented} label="Type" value=${kind} onChange=${setKind} options=${[{ value: 'all', label: 'Tout' }, { value: 'audio', label: 'Audio' }, { value: 'video', label: 'Vidéo' }]} /><span class="grow" /><${Button} icon="mic" onClick=${() => openVoice()}>Message vocal<//><${Button} kind="primary" icon="upload" onClick=${add}>Ajouter un enregistrement<//></div>
    ${query.add && html`<button type="button" class="card dropzone" onClick=${add}><span class="empty-icon"><${Icon} name="upload" size=${26} /></span><h3>Déposez un enregistrement ici, ou cliquez pour choisir</h3><p class="muted">Audio : MP3, WAV, M4A, OGG, FLAC. Vidéo : MP4, MOV, WebM, MKV, AVI.</p></button><br />`}
    <${Load} from=${from} skeleton=${html`<${Skeleton} rows=${6} height=${230} grid />`}>${({ recordings }) => {
      const shown = recordings.filter((r) => (kind === 'all' || r.kind === kind) && r.title.toLowerCase().includes(search.toLowerCase()));
      return shown.length ? html`<div class="card-grid">${shown.map((r) => html`<${RecordingCard} key=${r.id} rec=${r} percent=${percent[r.id]} />`)}</div>` : recordings.length ? html`<${Empty} icon="search-x" title="Aucun enregistrement ne correspond" />`
        : html`<div class="card"><${Empty} icon="audio-lines" title="Aucun enregistrement pour l’instant" text=${`Enregistrez un message vocal, ou ajoutez un fichier audio ou vidéo. Il est transcrit ${ONLINE ? 'par l’IA' : 'sur cet ordinateur'}, résumé, et accessible à la recherche.`}><${Button} kind="primary" icon="mic" onClick=${() => openVoice()}>Enregistrer un message vocal<//><${Button} icon="upload" onClick=${add}>Ajouter un enregistrement<//><//></div>`;
    }}<//><//>`;
}

// ------------------------------------------------------------ player
const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
function Player({ rec, media, time, setTime }) {
  const [playing, setPlaying] = useState(false), [duration, setDuration] = useState(rec.duration || 0), [rate, setRate] = useState(1), [volume, setVolume] = useState(1), [buffered, setBuffered] = useState(0), [error, setError] = useState(false), box = useRef(), measuring = useRef(false);
  const el = () => media.current, toggle = () => (el().paused ? el().play().catch(() => setError(true)) : el().pause()), seek = (t) => { el().currentTime = clamp(t, 0, duration || 0); setTime(el().currentTime); };
  const events = {
    ref: media, src: api.url(`recordings/${rec.id}/media`), preload: 'metadata', onPlay: () => setPlaying(true), onPause: () => setPlaying(false), onTimeUpdate: (e) => measuring.current || setTime(e.target.currentTime), onError: () => setError(true),
    onLoadedMetadata: (e) => { setError(false); if (isFinite(e.target.duration)) setDuration(e.target.duration); else { measuring.current = true; e.target.currentTime = 1e7; } },
    // A voice message kept as the browser made it does not say how long it is: going to its end reveals it.
    onDurationChange: (e) => { if (!isFinite(e.target.duration)) return; setDuration(e.target.duration); if (measuring.current) { measuring.current = false; e.target.currentTime = 0; setTime(0); } }, onProgress: (e) => e.target.buffered.length && setBuffered(e.target.buffered.end(e.target.buffered.length - 1)),
  };
  const keys = (e) => {
    if (e.target.closest('input[type=range]') && e.key.startsWith('Arrow')) return;
    const act = { ' ': toggle, k: toggle, ArrowLeft: () => seek(time - 5), ArrowRight: () => seek(time + 5), j: () => seek(time - 10), l: () => seek(time + 10), f: () => full() }[e.key];
    if (act && !(e.key === ' ' && e.target.tagName === 'BUTTON')) { e.preventDefault(); act(); }
  };
  const full = () => rec.kind === 'video' && (document.fullscreenElement ? document.exitFullscreen() : box.current.requestFullscreen());
  const at = duration ? (time / duration) * 100 : 0;
  return html`<div class=${cx('card player', rec.kind)} ref=${box} onKeyDown=${keys} tabindex="0" aria-label="Lecteur">
    ${rec.kind === 'video' ? html`<video ...${events} onClick=${toggle} playsInline />` : html`<audio ...${events} /><div class="audio-art"><${Icon} name="audio-lines" size=${40} /></div>`}
    ${error && html`<div class="notice error"><${Icon} name="circle-alert" /><span>Ce fichier ne peut pas encore être lu ici. S’il est en cours de traitement, attendez qu’il soit prêt.</span></div>`}
    <div class="player-bar"><div class="seek"><i class="buffer" style=${`width:${duration ? (buffered / duration) * 100 : 0}%`} /><i class="done" style=${`width:${at}%`} />${(rec.moments || []).map((m) => html`<button type="button" class="moment" key=${m.time} style=${`left:${duration ? (m.time / duration) * 100 : 0}%`} data-tip=${`${fmtDuration(m.time)}  ${m.title}`} aria-label=${m.title} onClick=${() => seek(m.time)} />`)}
        <input type="range" aria-label="Position" min="0" max=${duration || 1} step="0.1" value=${time} onInput=${(e) => seek(Number(e.target.value))} /></div>
      <div class="row"><${Button} kind="ghost" icon=${playing ? 'pause' : 'play'} tip=${playing ? 'Pause' : 'Lecture'} onClick=${toggle} /><${Button} kind="ghost" icon="undo-2" tip="Reculer de 10 secondes" onClick=${() => seek(time - 10)} /><${Button} kind="ghost" icon="redo-2" tip="Avancer de 10 secondes" onClick=${() => seek(time + 10)} /><span class="num small muted">${fmtDuration(time) || '0:00'} / ${fmtDuration(duration)}</span><span class="grow" />
        <button type="button" class="btn ghost small num" aria-label="Vitesse" onClick=${(e) => openMenu(e, RATES.map((r) => ({ label: `${r}x`, checked: r === rate, run: () => { setRate(r); el().playbackRate = r; } })))}>${rate}x</button>
        <${Button} kind="ghost" icon=${volume ? 'volume-2' : 'volume-x'} tip=${volume ? 'Couper le son' : 'Rétablir le son'} onClick=${() => { const v = volume ? 0 : 1; setVolume(v); el().volume = v; }} /><input class="volume" type="range" aria-label="Volume" min="0" max="1" step="0.05" value=${volume} onInput=${(e) => { setVolume(Number(e.target.value)); el().volume = Number(e.target.value); }} />${rec.kind === 'video' && html`<${Button} kind="ghost" icon="maximize" tip="Plein écran" onClick=${full} />`}</div></div></div>`;
}

function Transcript({ rec, time, seek }) {
  const [query, setQuery] = useState(''), box = useRef(), [follow, setFollow] = useState(true), list = rec.segments || [];
  let now = -1; list.forEach((s, i) => { if (s.start <= time + 0.05) now = i; });
  useEffect(() => { if (follow && !query && now >= 0) { const el = box.current?.querySelector('.now'); if (el) box.current.scrollTo({ top: el.offsetTop - box.current.clientHeight / 3, behavior: 'smooth' }); } }, [now, follow, query]);
  const plain = (t) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(), shown = query.trim() ? list.filter((s) => plain(s.text).includes(plain(query.trim()))) : list;
  if (!list.length) return html`<${Empty} icon="text-quote" title=${isBusy(rec.status) ? 'La transcription est en cours' : 'Aucune transcription'} text=${isBusy(rec.status) ? 'Vous pouvez déjà écouter l’enregistrement.' : rec.status === 'ready' ? 'Aucune parole entendue dans cet enregistrement.' : 'Lancez le traitement pour transcrire cet enregistrement.'} />`;
  return html`<div class="row transcript-tools"><${SearchBox} value=${query} onValue=${setQuery} placeholder="Rechercher dans la transcription" />${query && html`<span class="small muted num">${plural(shown.length, 'résultat')}</span>`}<span class="grow" /><${Button} size="small" kind=${follow ? 'on' : 'ghost'} icon="locate" tip="Suivre la lecture" onClick=${() => setFollow(!follow)} /><${Button} size="small" kind="ghost" icon="copy" tip="Copier" onClick=${() => copyText(list.map((s) => s.text).join('\n'))} /><${Button} size="small" kind="ghost" icon="download" tip="Télécharger" onClick=${(e) => openMenu(e, [{ label: 'Fichier texte', icon: 'file-type', run: () => download(api.url(`recordings/${rec.id}/transcript`)) }, { label: 'PDF', icon: 'file-text', run: () => attempt(async () => { const { document_id } = await api.post(`recordings/${rec.id}/transcript-pdf`); openDocument(document_id); }) }])} /></div>
    <div class="transcript" ref=${box} dir="auto">${shown.map((s) => html`<button type="button" key=${s.start} class=${cx(s === list[now] && 'now')} onClick=${() => seek(s.start)}><span class="num">${fmtDuration(s.start)}</span><span><${Mark} text=${s.text} query=${query} /></span></button>`)}${!shown.length && html`<${Empty} icon="search-x" title="Absent de cet enregistrement" />`}</div>`;
}

function Lecture({ id, query }) {
  const from = useData(`recordings/${id}`, ['recordings', 'documents', 'captures']), [tab, setTab] = useState(query.tab || 'transcript'), [time, setTime] = useState(0), media = useRef(), percent = useProgress()[id];
  const seek = (t) => { if (!media.current) return; media.current.currentTime = t; setTime(t); media.current.play().catch(() => {}); };
  if (from.error?.status === 404) return html`<div class="card"><${Empty} icon="audio-lines" title="Cet enregistrement n’existe plus"><${Button} onClick=${() => go('recordings')}>Tous les enregistrements<//><//></div>`;
  return html`<${Load} from=${from} skeleton=${html`<${Skeleton} rows=${2} height=${300} />`}>${(rec) => {
    const busy = isBusy(rec.status), moments = rec.moments || [];
    return html`<div class="toolbar"><${Button} kind="ghost" icon="arrow-left" onClick=${() => go('recordings')}>Enregistrements<//><span class="grow" /><${Button} icon="message-circle-more" disabled=${!rec.segments?.length} onClick=${() => go(`assistant?attach=recording:${id}`)}>Poser une question<//><${Button} kind="ghost" icon="ellipsis" tip="Plus" onClick=${(e) => recordingMenu(e, rec, (gone) => (gone ? go('recordings') : from.reload()))} /></div>
      <div class="lecture"><div class="stack"><${Player} key=${rec.web_path || rec.path} rec=${rec} media=${media} time=${time} setTime=${setTime} />
          <div class="card pad stack"><div class="row between"><h2>${rec.title}</h2><${Status} value=${rec.status} percent=${percent} /></div>
            ${busy && html`<${Progress} value=${rec.status === 'transcribing' ? percent : undefined} />`}${rec.status === 'error' && html`<div class="notice error"><${Icon} name="circle-alert" /><span class="grow">${rec.error}</span><${ActionButton} size="small" icon="rotate-cw" run=${() => api.post(`recordings/${id}/process`)}>Réessayer<//></div>`}${rec.status === 'ready' && rec.error && html`<div class="notice warn"><${Icon} name="triangle-alert" /><span>${rec.error}</span></div>`}
            ${rec.status === 'received' && html`<div class="notice"><${Icon} name="info" /><span class="grow">Cet enregistrement n’a pas été traité.</span><${ActionButton} size="small" kind="primary" run=${() => api.post(`recordings/${id}/process`)}>Transcrire<//></div>`}
            <div class="row small muted num wrap"><span>${fmtWhen(rec.recorded_at)}</span><span>${fmtDuration(rec.duration)}</span><span>${fmtSize(rec.size)}</span>${rec.language && html`<span>${new Intl.DisplayNames(['fr'], { type: 'language' }).of(rec.language)}</span>`}</div>
            <div class="row wrap"><${CourseSelect} class="fit" value=${rec.subject_id} onChange=${(subject_id) => attempt(async () => { await api.patch(`recordings/${id}`, { subject_id }); await from.reload(); })} /><${ClassHint} item=${rec} /></div>
            ${rec.documents.length > 0 && html`<div class="row wrap">${rec.documents.map((d) => html`<${Button} size="small" key=${d.id} icon=${DOC_KINDS[d.kind]?.[0]} onClick=${() => openDocument(d.id)}>${DOC_KINDS[d.kind]?.[1]}<//>`)}</div>`}
            ${rec.boards.length > 0 && html`<h3>Tableaux vus dans la vidéo</h3><div class="strip">${rec.boards.map((b) => html`<a href=${'#/capture/' + b.id} key=${b.id}><div class="thumb"><img loading="lazy" src=${api.url(`captures/${b.id}/thumb?v=${b.status}`)} alt=${b.title} /></div></a>`)}</div>`}</div></div>
        <section class="card lecture-side"><${Segmented} label="Contenu" value=${tab} onChange=${setTab} options=${[{ value: 'transcript', label: 'Transcription' }, { value: 'moments', label: 'Moments', count: moments.length }, { value: 'summary', label: 'Résumé' }]} />
          ${tab === 'transcript' && html`<${Transcript} rec=${rec} time=${time} seek=${seek} />`}
          ${tab === 'moments' && (moments.length ? html`<div class="list scroll">${moments.map((m) => html`<button type="button" class="item" key=${m.time} onClick=${() => seek(m.time)}><span class="num badge">${fmtDuration(m.time)}</span><strong class="grow">${m.title}</strong><${Icon} name="play" size=${15} /></button>`)}</div>` : html`<${Empty} icon="milestone" title="Aucun moment marqué" text="Les définitions, formules et conseils d’examen sont marqués ici quand l’enregistrement est résumé." />`)}
          ${tab === 'summary' && html`<div class="scroll">${rec.summary ? html`<div class="row summary-tools"><${Button} size="small" kind="ghost" icon="copy" onClick=${() => copyText(rec.summary)}>Copier<//><${ActionButton} size="small" kind="ghost" icon="rotate-cw" run=${async () => { await api.post(`recordings/${id}/summary`); await from.reload(); }}>Réécrire<//></div><${Markdown} text=${rec.summary} />` : html`<${Empty} icon="sparkles" title=${busy ? 'Le résumé suit la transcription' : 'Aucun résumé pour l’instant'} text=${rec.segments?.length ? 'Il est rédigé uniquement à partir de ce qui a été dit dans cet enregistrement.' : ''}>${rec.segments?.length && !busy ? html`<${ActionButton} kind="primary" icon="sparkles" run=${async () => { await api.post(`recordings/${id}/summary`); await from.reload(); }}>Rédiger le résumé<//>` : null}<//>`}</div>`}</section></div>`;
  }}<//>`;
}
export default ({ id, query }) => (id ? html`<${Lecture} id=${id} query=${query} key=${id} />` : html`<${Library} query=${query} />`);
