import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { Check, Eye, EyeOff, Loader2, TrendingUp } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { lovable } from "@/integrations/lovable/index";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const PWD_RULES = [
  { label: "Minimum 8 characters long", test: (p: string) => p.length >= 8 },
  { label: "At least one capital letter (A-Z)", test: (p: string) => /[A-Z]/.test(p) },
  { label: "At least one number (0-9)", test: (p: string) => /[0-9]/.test(p) },
  { label: "At least one special character (!@#$%...)", test: (p: string) => /[^A-Za-z0-9]/.test(p) },
];
const passwordValid = (p: string) => PWD_RULES.every((r) => r.test(p));

const COMMON_PASSWORDS = [
  "password", "qwerty", "letmein", "welcome", "iloveyou", "admin", "dragon", "monkey", "shadow",
  "football", "baseball", "sunshine", "princess", "superman", "batman", "master", "hello", "freedom",
  "whatever", "trustno1", "starwars", "quantprompt", "trading", "deltaexchange",
];

// True when the password is predictable: dictionary word + digits, sequential/repeated
// characters, keyboard walks, or only case/symbol decoration of a common word.
function isCommonPassword(p: string): boolean {
  const lower = p.toLowerCase();
  const stripped = lower.replace(/[^a-z]/g, "");
  if (COMMON_PASSWORDS.some((w) => lower.startsWith(w) || stripped === w)) return true;
  if (/^(.)\1+$/.test(lower)) return true; // aaaaaaa
  // sequential runs like abcd / 1234 / 9876 (forward or backward), length >= 4
  for (let i = 0; i + 3 < lower.length; i++) {
    const a = lower.charCodeAt(i);
    if (a + 1 === lower.charCodeAt(i + 1) && a + 2 === lower.charCodeAt(i + 2) && a + 3 === lower.charCodeAt(i + 3)) return true;
    if (a - 1 === lower.charCodeAt(i + 1) && a - 2 === lower.charCodeAt(i + 2) && a - 3 === lower.charCodeAt(i + 3)) return true;
  }
  if (/(qwerty|asdf|zxcv|1qaz|qaz)/.test(lower)) return true; // keyboard walks
  return false;
}

type Strength = "empty" | "weak" | "medium" | "strong";

function passwordStrength(p: string): Strength {
  if (!p) return "empty";
  if (!passwordValid(p) || isCommonPassword(p)) return p.length >= 8 && isCommonPassword(p) ? "weak" : "weak";
  let score = 0;
  if (p.length >= 12) score++;
  if (/[a-z]/.test(p) && /[A-Z]/.test(p)) score++;
  if (/[0-9]/.test(p)) score++;
  if (/[^A-Za-z0-9]/.test(p)) score++;
  if (new Set(p).size >= p.length * 0.7) score++; // good character variety
  return score >= 4 ? "strong" : "medium";
}

const STRENGTH_META: Record<Exclude<Strength, "empty">, { label: string; bar: string; text: string }> = {
  weak: { label: "Weak", bar: "bg-red-500", text: "text-red-500" },
  medium: { label: "Medium", bar: "bg-yellow-500", text: "text-yellow-500" },
  strong: { label: "Strong", bar: "bg-green-500", text: "text-green-500" },
};

function StrengthMeter({ password }: { password: string }) {
  const strength = passwordStrength(password);
  if (strength === "empty") return null;
  const filled = strength === "weak" ? 1 : strength === "medium" ? 2 : 3;
  const meta = STRENGTH_META[strength];
  return (
    <div className="space-y-1.5">
      <div className="flex gap-1.5" role="meter" aria-valuemin={0} aria-valuemax={3} aria-valuenow={filled} aria-label={`Password strength: ${meta.label}`}>
        {[0, 1, 2].map((i) => (
          <span key={i} className={`h-1.5 flex-1 rounded-full ${i < filled ? meta.bar : "bg-muted"}`} />
        ))}
      </div>
      <p className={`text-xs font-medium ${meta.text}`}>
        {meta.label}
        {strength === "weak" && isCommonPassword(password) && passwordValid(password)
          ? " — this password is too common or easy to guess. Please mix random characters."
          : strength === "weak"
            ? " — meet all the requirements below."
            : strength === "medium"
              ? " — add length and variety to make it strong."
              : " — great password."}
      </p>
    </div>
  );
}

// All checklist rules green = allowed; the strength meter is advisory only.
const canSubmitSignup = (p: string) => passwordValid(p);

function PasswordInput({ value, onChange, autoComplete }: { value: string; onChange: (v: string) => void; autoComplete: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input
        type={show ? "text" : "password"}
        required
        minLength={6}
        placeholder="Password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        className="pr-10"
      />
      <button
        type="button"
        aria-label={show ? "Hide password" : "Show password"}
        tabIndex={-1}
        onClick={() => setShow((s) => !s)}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:text-foreground"
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

const safePath = (p?: string) => (p && p.startsWith("/") && !p.startsWith("//") ? p : "/strategy");

export const Route = createFileRoute("/auth")({
  validateSearch: (s) => z.object({ mode: z.enum(["login", "signup"]).optional(), redirect: z.string().optional() }).parse(s),
  head: () => ({
    meta: [
      { title: "Log in or sign up — Quantprompt" },
      { name: "description", content: "Access your Quantprompt AI trading dashboard, saved strategies and Delta Exchange bots." },
      { property: "og:title", content: "Log in or sign up — Quantprompt" },
      { property: "og:description", content: "Access your Quantprompt AI trading dashboard." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

function AuthPage() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"login" | "signup" | "forgot">(search.mode ?? "login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const dest = safePath(search.redirect);

  useEffect(() => { setMode(search.mode ?? "login"); }, [search.mode]);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { if (data.session) navigate({ to: dest, replace: true }); });
    const { data: sub } = supabase.auth.onAuthStateChange((e, s) => { if (s && e === "SIGNED_IN") navigate({ to: dest, replace: true }); });
    return () => sub.subscription.unsubscribe();
  }, [dest]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "signup" && !canSubmitSignup(password)) return;
    setBusy(true); setNotice("");
    try {
      if (mode === "login") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + dest } });
        if (error) throw error;
        if (data.session) { navigate({ to: dest, replace: true }); return; }
        // Try immediate sign-in (works when auto-confirm is on).
        const { data: s } = await supabase.auth.signInWithPassword({ email, password });
        if (s.session) { navigate({ to: dest, replace: true }); return; }
        setNotice("Account created. Email confirmation is still required by the server — check your inbox.");
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${window.location.origin}/reset-password` });
        if (error) throw error;
        setNotice("Password reset link sent — check your email.");
      }
    } catch (err) {
      const msg = (err as Error).message || "";
      toast.error(/weak|pwned|leaked|compromised/i.test(msg) ? "This password appears in known data breaches. Please choose a different one." : msg);
    } finally { setBusy(false); }
  }

  const GOOGLE_FALLBACK = "Google Login requires API configuration. Please use the direct Email/Password option instead.";
  async function google() {
    sessionStorage.setItem("qp.after-login", dest);
    try {
      const r = await lovable.auth.signInWithOAuth("google", { redirect_uri: window.location.origin });
      if (r.error) { toast.error(GOOGLE_FALLBACK); return; }
      if (r.redirected) return;
      navigate({ to: dest, replace: true });
    } catch {
      toast.error(GOOGLE_FALLBACK);
    }
  }

  return (
    <main className="grid min-h-[calc(100vh-60px)] place-items-center px-5 py-10">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-glow">
        <div className="mb-5 flex items-center gap-2">
          <div className="grid h-8 w-8 place-items-center rounded-lg bg-primary text-primary-foreground"><TrendingUp className="h-4 w-4" /></div>
          <h1 className="text-lg font-semibold">{mode === "signup" ? "Create your account" : mode === "forgot" ? "Reset password" : "Welcome back"}</h1>
        </div>
        {mode !== "forgot" && (
          <>
            <Button variant="secondary" className="w-full" onClick={google}>Continue with Google</Button>
            <div className="my-4 flex items-center gap-3 text-[11px] text-muted-foreground"><span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" /></div>
          </>
        )}
        <form onSubmit={submit} className="space-y-3">
          <Input type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
          {mode !== "forgot" && (
            <div className="space-y-2">
              <PasswordInput value={password} onChange={setPassword} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
              {mode === "signup" && <StrengthMeter password={password} />}
              {mode === "signup" && (
                <ul className="space-y-1 pl-1 text-xs">
                  {PWD_RULES.map((rule) => {
                    const ok = rule.test(password);
                    return (
                      <li key={rule.label} className={`flex items-center gap-1.5 ${ok ? "text-green-500" : "text-muted-foreground"}`}>
                        <span className={`grid h-3.5 w-3.5 place-items-center rounded-full border ${ok ? "border-green-500" : "border-muted-foreground/40"}`}>
                          {ok && <Check className="h-2.5 w-2.5" />}
                        </span>
                        {rule.label}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
          <Button type="submit" className="w-full font-semibold" disabled={busy || (mode === "signup" && !canSubmitSignup(password))}>
            {busy && <Loader2 className="animate-spin" />}{mode === "signup" ? "Sign up" : mode === "forgot" ? "Send reset link" : "Log in"}
          </Button>
        </form>
        {notice && <p className="mt-3 rounded-md bg-primary/10 p-2 text-xs text-primary">{notice}</p>}
        <div className="mt-4 flex justify-between text-xs text-muted-foreground">
          {mode === "login" ? (
            <>
              <button onClick={() => setMode("forgot")} className="hover:text-foreground">Forgot password?</button>
              <Link to="/auth" search={{ mode: "signup", redirect: search.redirect }} className="hover:text-foreground">Create account</Link>
            </>
          ) : (
            <Link to="/auth" search={{ mode: "login", redirect: search.redirect }} onClick={() => setMode("login")} className="hover:text-foreground">Already have an account? Log in</Link>
          )}
        </div>
      </div>
    </main>
  );
}
