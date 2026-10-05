import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const Route = createFileRoute("/reset-password")({
  head: () => ({
    meta: [
      { title: "Set a new password — Quantprompt" },
      { name: "description", content: "Choose a new password for your Quantprompt account." },
      { property: "og:title", content: "Set a new password — Quantprompt" },
      { property: "og:description", content: "Choose a new password for your Quantprompt account." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ResetPassword,
});

function ResetPassword() {
  const [password, setPassword] = useState("");
  const navigate = useNavigate();
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const { error } = await supabase.auth.updateUser({ password });
    if (error) { toast.error(error.message); return; }
    toast.success("Password updated");
    navigate({ to: "/strategy" });
  }
  return (
    <main className="grid min-h-[calc(100vh-60px)] place-items-center px-5">
      <form onSubmit={save} className="w-full max-w-sm space-y-3 rounded-2xl border border-border bg-card p-6">
        <h1 className="text-lg font-semibold">Set a new password</h1>
        <Input type="password" required minLength={6} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="New password" autoComplete="new-password" />
        <Button type="submit" className="w-full">Save password</Button>
      </form>
    </main>
  );
}
