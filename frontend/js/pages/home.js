// Opening page of the web application.
import { html, useEffect, useRef, go, courses, settings, device, user, ONLINE } from '../core.js';
import { Icon, openMenu } from '../ui.js';
import { CapturePill, PAGES } from '../shell.js';

const VIDEO = 'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20260328_065045_c44942da-53c6-4804-b734-f9e07fc22e08.mp4';
const TOOLS = ['Groq', 'Whisper', 'Tesseract', 'Wokwi', 'Three.js', 'KaTeX'];
const FADE = 0.5;      // seconds, at the start and at the end of each loop

export function Background({ still }) {
  const ref = useRef();
  useEffect(() => {
    const video = ref.current;
    let frame, wait, alive = true;
    if (still) { video.style.opacity = 1; video.pause(); return undefined; }
    const play = () => { if (alive) video.play().catch(() => {}); };       // refused or offline: the plain dark background stays
    const fade = () => {
      const { currentTime: t, duration: d } = video;
      if (d && !video.ended) video.style.opacity = Math.max(0, Math.min(1, t / FADE, (d - t) / FADE));
      frame = requestAnimationFrame(fade);
    };
    const again = () => { video.style.opacity = 0; wait = setTimeout(() => { video.currentTime = 0; play(); }, 100); };
    video.style.opacity = 0;
    video.addEventListener('ended', again);
    play(); fade();
    return () => { alive = false; cancelAnimationFrame(frame); clearTimeout(wait); video.removeEventListener('ended', again); video.pause(); };
  }, [still]);
  return html`<video ref=${ref} class="home-video" src=${VIDEO} muted playsinline preload="auto" aria-hidden="true" tabindex="-1" />`;
}

export default function Home() {
  const s = settings.use(), list = courses.use(), { recording } = device.use(), visitor = user.use();
  const still = !!s['appearance.reduce_motion'] || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const features = (e) => openMenu(e, PAGES.filter((p) => !['overview', 'courses', 'settings'].includes(p.id)).map((p) => ({ label: p.label, icon: p.icon, run: () => go(p.id) })));
  const learning = (e) => openMenu(e, [...list.slice(0, 8).map((c) => ({ label: c.name, icon: 'book-open', run: () => go('courses/' + c.id) })), list.length > 0 && null, { label: list.length ? 'All courses' : 'Create your first course', icon: 'library', run: () => go('courses') }]);
  return html`<div class="home" data-theme="dark"><div class="home-stage"><${Background} still=${still} />
    <section class="hero"><div class="hero-blur" />
      <header><div class="home-nav">
          <div class="home-logo"><img src="/assets/icon.svg" alt="" /><span>EduVision AI</span></div>
          <nav aria-label="Main"><button type="button" aria-haspopup="menu" onClick=${features}>Features<${Icon} name="chevron-down" size=${16} /></button>
            <button type="button" onClick=${() => go('studio')}>3D studio</button><button type="button" onClick=${() => go('timetable')}>Timetable</button>
            <button type="button" aria-haspopup="menu" onClick=${learning}>Learning<${Icon} name="chevron-down" size=${16} /></button></nav>
          <div class="home-end">${recording.state !== 'idle' && html`<${CapturePill} />`}<button type="button" class="hero-pill liquid-glass" onClick=${() => go(ONLINE && !visitor ? 'login' : 'assistant')}>${ONLINE && !visitor ? 'Sign in' : 'Ask the assistant'}</button></div>
        </div><div class="home-line" /></header>
      <div class="hero-centre"><h1>EduVision <span>AI</span></h1>
        <p class="hero-sub">Your whiteboards and lectures, turned into courses you can question</p>
        <button type="button" class="hero-pill large liquid-glass" onClick=${() => go(ONLINE ? 'login' : 'overview')}>Enter my classroom</button></div>
      <div class="home-tools"><p>Built with tools<br />${' '}you can rely on</p>
        <div class="marquee"><div>${[...TOOLS, ...TOOLS].map((name, i) => html`<span key=${i} aria-hidden=${i >= TOOLS.length}><i class="liquid-glass">${name[0]}</i>${name}</span>`)}</div></div></div>
    </section></div></div>`;
}
