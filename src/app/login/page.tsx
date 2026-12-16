import type { Metadata } from "next";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = {
  title: "Sign in | RouteBook",
};

type LoginPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function noticeFrom(value: string | string[] | undefined) {
  if (value === "signed-out") return "signed-out" as const;
  if (value === "session-expired") return "session-expired" as const;
  return null;
}

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const { notice } = await searchParams;

  return (
    <main className="login-page">
      <aside aria-label="About RouteBook" className="login-brand-panel">
        <div className="workspace-brand">
          <span aria-hidden="true" className="workspace-brand-mark">R</span>
          <span className="workspace-brand-name">RouteBook</span>
        </div>
        <div className="login-brand-copy">
          <h2>Every route, in good hands.</h2>
          <p>
            A clear view of your customers, deliveries, and daily operations starts here.
          </p>
          <span aria-hidden="true" className="login-route-mark">
            <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" viewBox="0 0 40 40">
              <path d="M7 31c7 0 7-11 14-11s7-11 14-11" strokeDasharray="3 4" />
              <circle cx="7" cy="31" r="3" fill="currentColor" />
              <circle cx="21" cy="20" r="3" fill="currentColor" />
              <path d="M29 9c0-3.3 2.7-6 6-6s6 2.7 6 6c0 4.5-6 10-6 10s-6-5.5-6-10Z" fill="currentColor" transform="translate(-1 2) scale(.9)" />
            </svg>
          </span>
        </div>
        <p className="login-brand-footnote">RouteBook · Staff workspace</p>
      </aside>
      <section className="login-form-panel">
        <div className="login-form-card">
          <div className="workspace-brand login-card-brand">
            <span aria-hidden="true" className="workspace-brand-mark">R</span>
            <span className="workspace-brand-name">RouteBook</span>
          </div>
          <span className="workspace-kicker">Staff sign-in</span>
          <h1 className="mt-5 text-2xl font-bold tracking-tight text-slate-950">
            Sign in to your account
          </h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">
            Use the account provided by your RouteBook administrator.
          </p>
          <SignInForm notice={noticeFrom(notice)} />
        </div>
      </section>
    </main>
  );
}
