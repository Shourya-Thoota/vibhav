import { lazy, Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { DiscordMark, GitHubMark, GoogleMark, MicrosoftMark } from "../../src/components/SocialSignInMarks";
import { apiBase } from "./api-base";
import { appPlatform } from "./app-platform";
import { isDesktopApp } from "../../src/desktop-app.js";
import { APPS, BRAND_NAME, ENTRANCE_EMAIL_KEY, HEADLINE, LOG_IN, NAV_LINKS, PLATFORM_APPS, PRIVACY_LINK, PRIVACY_NOTE, SIGN_IN, SOON, SOON_PROVIDERS, TRY, VALUE_PROP } from "./home-copy";
import { HomeFooter, HomeMore } from "./HomeSections";
import { AndroidMark, LaptopMark } from "./PlatformMarks";

// The demo is its own chunk, so the ways in are ready before it arrives.
const ProductDemo = lazy(() => import("../../src/components/ProductDemo"));

// The same providers, order and storage key as the sign-in page (src/App.jsx); only the ones the server reports are offered.
const PROVIDERS = [
  { id: "google", label: "Google", Mark: GoogleMark },
  { id: "github", label: "GitHub", Mark: GitHubMark },
  { id: "microsoft", label: "Microsoft", Mark: MicrosoftMark },
  { id: "discord", label: "Discord", Mark: DiscordMark },
];

function SignInCard() {
  // Null until the server has answered, so "Soon" is never said of a provider that turns out to be set up.
  const [available, setAvailable] = useState<string[] | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let mounted = true;
    fetch(`${apiBase()}/api/sign-in-options`, { credentials: "include", headers: { Accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((options) => { if (mounted && Array.isArray(options?.socialProviders)) setAvailable(options.socialProviders); })
      .catch(() => { /* No buttons then; email still works. */ });
    // Coming back with the browser's Back button must not leave a button saying "Connecting…".
    const restore = () => setBusy("");
    window.addEventListener("pageshow", restore);
    return () => { mounted = false; window.removeEventListener("pageshow", restore); };
  }, []);

  async function startSocial(id: string, label: string) {
    setBusy(id);
    setError("");
    // Remembered so an error that comes back names the right provider.
    try { sessionStorage.setItem("vibhavgpt-social-provider", id); localStorage.setItem("vibhavgpt-social-provider", id); } catch { /* storage unavailable */ }
    try {
      const response = await fetch(`${apiBase()}/api/auth/sign-in/social`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ provider: id, callbackURL: `${location.origin}/app`, errorCallbackURL: `${location.origin}/app` }),
      });
      const result = response.ok ? await response.json().catch(() => null) : null;
      if (result?.url) { location.assign(result.url); return; }
    } catch { /* reported below */ }
    setError(`${label} sign-in could not be started. Please try again.`);
    setBusy("");
  }

  function continueWithEmail(event: FormEvent) {
    event.preventDefault();
    try { sessionStorage.setItem(ENTRANCE_EMAIL_KEY, email.trim()); } catch { /* storage unavailable: the sign-in page asks again */ }
    location.assign(SIGN_IN.href);
  }

  const offered = PROVIDERS.filter((provider) => available?.includes(provider.id));
  const soon = available ? PROVIDERS.filter((provider) => SOON_PROVIDERS.includes(provider.id) && !available.includes(provider.id)) : [];
  return (
    <div className="home-start__card">
      {offered.map(({ id, label, Mark }) => (
        <button key={id} type="button" className="home-start__btn home-start__provider" data-provider={id} disabled={Boolean(busy)} onClick={() => startSocial(id, label)}>
          <Mark />
          {busy === id ? "Connecting…" : `Continue with ${label}`}
        </button>
      ))}
      {soon.length > 0 && (
        <div className="home-start__soon">
          {soon.map(({ id, label, Mark }) => (
            <button key={id} type="button" className="home-start__btn" data-soon={id} disabled>
              <Mark />
              {id === "microsoft" ? `Continue with ${label}` : label}
              <span className="home-start__tag">{SOON}</span>
            </button>
          ))}
        </div>
      )}
      {offered.length + soon.length > 0 && <p className="home-start__or">or</p>}
      <form className="home-start__form" onSubmit={continueWithEmail}>
        <input className="home-start__input" type="email" name="email" required autoComplete="username" aria-label="Email" placeholder="Enter your email" value={email} onChange={(event) => setEmail(event.target.value)} />
        <button type="submit" className="home-start__btn home-start__btn--primary">Continue with email</button>
      </form>
      {error && <p className="home-start__error" role="alert">{error}</p>}
      <p className="home-start__note">{PRIVACY_NOTE} <a href={PRIVACY_LINK.href}>{PRIVACY_LINK.label}</a></p>
    </div>
  );
}

// The download button names the visitor's own system. Inside the Android or Windows app there is nothing to download.
function AppsButton() {
  const native = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.();
  if (native || isDesktopApp()) return null;
  const platform = appPlatform(navigator.userAgent, navigator.maxTouchPoints);
  if (platform === "mac") return <p className="home-start__apps home-start__apps--soon"><LaptopMark />{PLATFORM_APPS.mac.label}</p>;
  if (platform === "windows") return <a className="home-start__apps" href={PLATFORM_APPS.windows.href}><LaptopMark />{PLATFORM_APPS.windows.label}</a>;
  if (platform === "android") return <a className="home-start__apps" href={PLATFORM_APPS.android.href}><AndroidMark />{PLATFORM_APPS.android.label}</a>;
  return <a className="home-start__apps" href={APPS.href}>{APPS.label}</a>;
}

// The demo keeps the workspace's own look, sidebar and all, a size smaller: beside the sign-in card it is laid out DEMO_WIDTH wide and
// zoomed to its column, like a film of the workspace. Where the column is narrow it lays itself out for that width instead.
const DEMO_WIDTH = 780;

function DemoStage() {
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const wide = window.matchMedia("(min-width: 961px)");
    const fit = () => {
      const width = element.clientWidth;
      // CSS zoom rather than a transform: zoom lays the text out at its real size, so it stays sharp. A transform paints the
      // demo large and shrinks the picture, which blurs it.
      element.toggleAttribute("data-scaled", wide.matches && width >= 500);
      element.style.setProperty("--demo-scale", String(width / DEMO_WIDTH));
    };
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    fit();
    return () => observer.disconnect();
  }, []);
  return (
    <div className="home-start__demo" ref={stage}>
      <Suspense fallback={null}><ProductDemo /></Suspense>
    </div>
  );
}

// The logged-out entrance at / (2026-12-26): a header; one screen with the ways in beside a scripted product demo; then the
// plans, common questions and the site's footer. Signed-in visitors never see it: main.tsx sends them straight into chat
// before this mounts.
export default function App() {
  return (
    <div className="home-start">
      <header className="home-start__top">
        <span className="home-start__brand">
          <img className="home-start__mark" src="/brand/vibhavgpt-icon-512.png" width="32" height="32" alt="" decoding="async" draggable={false} />
          <span className="home-start__name">{BRAND_NAME}</span>
        </span>
        <nav className="home-start__nav" aria-label="Main">
          {NAV_LINKS.map((link) => (
            <a key={link.href} className="home-start__page" href={link.href}>{link.label}</a>
          ))}
          <a className="home-start__login" href={LOG_IN.href}>{LOG_IN.label}</a>
          <a className="home-start__try" href={TRY.href}>{TRY.label}</a>
        </nav>
      </header>
      <main>
        <div className="home-start__body">
          <div className="home-start__center">
            <h1 className="home-start__headline">{HEADLINE}</h1>
            <p className="home-start__line">{VALUE_PROP}</p>
            <SignInCard />
            <AppsButton />
          </div>
          <DemoStage />
        </div>
        <HomeMore />
      </main>
      <HomeFooter />
    </div>
  );
}
