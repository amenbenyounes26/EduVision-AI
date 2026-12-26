// Markdown with formulas, tables, highlighted code and clickable citations. Everything is sanitised.
import { html, useMemo } from './core.js';
import { marked } from '../vendor/marked.js';
import DOMPurify from '../vendor/purify.js';
import hljs from '../vendor/highlight.js';
import katex from '../vendor/katex/katex.js';
import { copyText, cx } from './ui.js';

if (!document.getElementById('katex-css')) document.head.append(Object.assign(document.createElement('link'), { id: 'katex-css', rel: 'stylesheet', href: '/assets/vendor/katex/katex.min.css' }));

const FORMULA = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\w])\$(?!\s)([^$\n]+?)(?<![\s\\])\$(?![\d$])/g;
const escape = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function toHtml(source, cited) {
  const kept = [];                         // formulas are set aside: Markdown would read _ and * inside them
  const keep = (value) => `\uE000${kept.push(value) - 1}\uE001`;
  const text = source.replace(FORMULA, (all, code, a, b, c, d) => {
    if (code) return code;
    const block = a ?? b, tex = block ?? c ?? d;
    return keep(katex.renderToString(tex.trim(), { displayMode: block !== undefined, throwOnError: false, output: 'html' }));
  });
  const renderer = new marked.Renderer();
  renderer.code = ({ text: code, lang }) => {
    const known = lang && hljs.getLanguage(lang.split(/\s/)[0]);
    const body = known ? hljs.highlight(code, { language: lang.split(/\s/)[0] }).value : escape(code);
    return `<div class="code"><div class="code-head"><span>${escape(lang || 'texte')}</span><button type="button" data-copy>Copier</button></div><pre><code>${body}</code></pre></div>`;
  };
  renderer.table = function table(token) { return `<div class="table-wrap">${marked.Renderer.prototype.table.call(this, token)}</div>`; };
  renderer.html = ({ text: raw }) => escape(raw);
  let out = marked.parse(text, { renderer, gfm: true, breaks: true, async: false });
  if (cited) out = out.replace(/(<(?:pre|code)[\s\S]*?<\/(?:pre|code)>)|\[(\d{1,2})\]/g, (all, code, n) => code || (cited.has(Number(n)) ? `<button type="button" class="cite" data-cite="${n}" aria-label="Source ${n}">${n}</button>` : ''));
  out = out.replace(/\uE000(\d+)\uE001/g, (_, i) => kept[Number(i)]);
  return DOMPurify.sanitize(out, { ADD_ATTR: ['data-copy', 'data-cite', 'target'], FORBID_TAGS: ['style', 'form', 'input', 'img', 'iframe'] });
}

export function Markdown({ text, sources, onCite, class: c }) {
  const body = useMemo(() => toHtml(text || '', sources ? new Set(sources.map((s) => s.n)) : null), [text, sources]);
  const click = (e) => {
    const copy = e.target.closest('[data-copy]'), cite = e.target.closest('[data-cite]'), link = e.target.closest('a');
    if (copy) copyText(copy.closest('.code').querySelector('code').textContent);
    if (cite) onCite?.(Number(cite.dataset.cite));
    if (link) { e.preventDefault(); if (/^https?:/.test(link.href)) window.open(link.href, '_blank', 'noopener'); }
  };
  return html`<div class=${cx('markdown', c)} dir="auto" onClick=${click} dangerouslySetInnerHTML=${{ __html: body }} />`;
}
