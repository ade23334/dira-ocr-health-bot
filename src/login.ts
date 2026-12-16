function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
  })[char]!);
}

export function renderLoginPage(next: string, error: string | null): string {
  const errorHtml = error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><title>Sign in · D2C Telcare</title>
<style>
:root{--d2c-blue:#0064ff;--d2c-deep:#0050cc;font-family:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#10243e;background:#eff6ff;font-synthesis:none}
*{box-sizing:border-box}
body{display:grid;min-height:100vh;place-items:center;margin:0;padding:32px;background:radial-gradient(ellipse at 14% 12%,#dcecff 0,transparent 38%),linear-gradient(145deg,#f8fbff,#eaf3ff)}
.shell{display:grid;grid-template-columns:.88fr 1.12fr;width:min(100%,1000px);min-height:570px;overflow:hidden;border:1px solid #fff;border-radius:22px;background:#fff;box-shadow:0 32px 86px -42px #164a8a66}
.welcome{position:relative;isolation:isolate;display:flex;flex-direction:column;justify-content:space-between;overflow:hidden;padding:44px 42px;color:#fff;background:linear-gradient(150deg,#1684ff 0%,var(--d2c-blue) 52%,#004bb8 100%)}
.welcome:before{position:absolute;z-index:-1;right:-118px;bottom:-156px;width:365px;height:365px;border:1px solid #d6ebff66;border-radius:50%;box-shadow:0 0 0 24px #ffffff12,0 0 0 56px #ffffff0b,0 0 0 92px #ffffff07;content:""}
.welcome:after{position:absolute;z-index:-1;right:13%;bottom:16%;width:92px;height:206px;border-radius:60px;background:linear-gradient(160deg,#65b5ffdd,#0050cc88);box-shadow:-106px 84px 0 -12px #39a2ff99,76px 110px 0 -16px #0b5acb88;content:"";transform:rotate(-30deg)}
.welcome-copy{position:relative;z-index:1;max-width:330px;margin-top:64px}
.welcome-label{margin:0 0 16px;color:#d9ecff;font-size:11px;font-weight:800;letter-spacing:.16em;text-transform:uppercase}
h1{margin:0;color:#fff;font-size:clamp(34px,4vw,47px);line-height:1.04;letter-spacing:-.055em}
h1 span{color:#d9ecff}
.welcome-text{max-width:300px;margin:18px 0 0;color:#eef6ff;font-size:14px;line-height:1.7}
.welcome-foot{position:relative;z-index:1;margin:40px 0 0;color:#d1e6ff;font-size:11px;letter-spacing:.03em}
.login-panel{display:grid;place-items:center;padding:56px 64px;background:#fff}
.login-content{width:min(100%,390px)}
.brand{display:block;width:174px;height:auto;max-height:58px;object-fit:contain;object-position:left center;margin-bottom:43px}
.eyebrow{margin:0 0 9px;color:var(--d2c-blue);font-size:10px;font-weight:800;letter-spacing:.15em;text-transform:uppercase}
h2{margin:0;color:#10243e;font-size:32px;letter-spacing:-.045em}
.intro{margin:11px 0 30px;color:#687b91;font-size:13px;line-height:1.65}
label{display:block;margin:17px 0 7px;color:#30465f;font-size:12px;font-weight:700}
input{width:100%;height:47px;padding:0 14px;border:1px solid #d7e2f0;border-radius:9px;background:#fbfdff;color:#10243e;font:inherit;font-size:14px;outline:none}
input:focus{border-color:var(--d2c-blue);box-shadow:0 0 0 3px #0064ff20}
button{width:100%;height:47px;margin-top:22px;border:0;border-radius:9px;background:linear-gradient(105deg,#087dff,var(--d2c-deep));color:#fff;font:inherit;font-size:13px;font-weight:750;cursor:pointer;box-shadow:0 8px 20px -12px #0050cc}
button:hover:enabled{filter:brightness(.96);transform:translateY(-1px)}button:disabled{cursor:not-allowed;opacity:.55}
.help{margin:13px 0 0;color:#8493a5;font-size:11px;line-height:1.5}
.error{margin:16px 0 0;padding:11px 13px;border-left:3px solid #d92d20;border-radius:6px;background:#fff2f1;color:#9f1d16;font-size:12px;line-height:1.45}
.foot{margin:30px 0 0;padding-top:18px;border-top:1px solid #e8eef6;color:#78889b;font-size:10px;line-height:1.6}
@media(max-width:760px){body{padding:18px}.shell{grid-template-columns:1fr;max-width:520px;min-height:0}.welcome{min-height:230px;padding:30px 32px}.welcome-copy{margin-top:27px}.welcome-text{max-width:360px;margin-top:10px}.welcome-foot{margin-top:28px}.welcome:before{right:-170px;bottom:-235px}.welcome:after{right:18%;bottom:10%;transform:scale(.7) rotate(-30deg)}.login-panel{padding:38px 34px}.brand{margin-bottom:30px}}
@media(max-width:420px){body{padding:10px}.shell{border-radius:16px}.welcome{min-height:205px;padding:25px 24px}.welcome-copy{margin-top:22px}h1{font-size:34px}.welcome-text{font-size:12px}.welcome-foot{font-size:10px}.login-panel{padding:30px 24px}.brand{margin-bottom:25px}}
</style></head>
<body><main class="shell">
<section class="welcome" aria-label="D2C Telcare dashboard">
<div class="welcome-copy">
<p class="welcome-label">DIRA CRM MONITORING</p>
<h1>Welcome to<br><span>D2C Telcare</span></h1>
<p class="welcome-text">A clear view of OCR, payments and service health for the team looking after DIRA.</p>
</div>
<p class="welcome-foot">Internal operations workspace</p>
</section>
<section class="login-panel" aria-labelledby="signin-title">
<div class="login-content">
<img class="brand" src="/assets/d2c-telcare-logo.png" alt="D2C Telcare">
<p class="eyebrow">Operations access</p><h2 id="signin-title">Sign in</h2>
<p class="intro">Access the DIRA monitoring workspace.</p>
<form action="/login" method="post">
<input type="hidden" name="next" value="${escapeHtml(next)}">
<label for="username">Username or email</label>
<input id="username" name="username" type="text" autocomplete="username" maxlength="254" required>
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" maxlength="1024" required>
<button type="submit">Sign in</button>
</form>
${errorHtml}
<p class="help">Forgot your password? Contact your team lead.</p>
<p class="foot">D2C Telcare · DIRA CRM monitoring<br>Access is limited to authorized developers.</p>
</div>
</section>
</main></body></html>`;
}
