// Sign-in page of the online version: an account, or a private guest space.
import { html, useState, api, route, go } from '../core.js';
import { Icon, Button, Field, Input, useSubmit } from '../ui.js';
import { Background } from './home.js';

/** The page starts again so that nothing of the previous visitor stays in memory. */
const enter = () => { if (['login', 'home'].includes(route.get().page)) go('overview'); location.reload(); };

export default function Login() {
  const [email, setEmail] = useState(''), [password, setPassword] = useState('');
  const [run, busy, error] = useSubmit(async () => { await api.post('session', { email, password }); enter(); });
  const [guest, waiting, refused] = useSubmit(async () => { await api.post('session/guest'); enter(); });
  return html`<div class="home login" data-theme="dark"><div class="home-stage"><${Background} still=${matchMedia('(prefers-reduced-motion: reduce)').matches} />
    <main class="login-page"><a class="home-logo" href="#/"><img src="/assets/icon.svg" alt="" /><span>EduVision AI</span></a>
      <form class="login-card glass" onSubmit=${run}><h1>Sign in</h1>
        <${Field} label="Email"><${Input} type="email" name="email" autocomplete="username" required autofocus value=${email} onValue=${setEmail} /><//>
        <${Field} label="Password"><${Input} type="password" name="password" autocomplete="current-password" required value=${password} onValue=${setPassword} /><//>
        ${error && html`<div class="notice error" role="alert"><${Icon} name="circle-alert" /><span>${error}</span></div>`}
        <${Button} kind="primary" type="submit" busy=${busy}>Sign in<//>
        <div class="login-or"><span>or</span></div>
        <${Button} icon="user-round" busy=${waiting} onClick=${guest}>Continue as guest<//>
        ${refused && html`<div class="notice error" role="alert"><${Icon} name="circle-alert" /><span>${refused}</span></div>`}
        <p class="small">A guest gets a private space with sample courses. It is deleted after 14 days without a visit.</p></form></main></div></div>`;
}
