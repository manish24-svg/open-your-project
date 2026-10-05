import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

export const sendTelegram = createServerFn({ method: "POST" })
  .inputValidator((d) =>
    z.object({
      token: z.string().regex(/^\d+:[A-Za-z0-9_-]{20,}$/, "Invalid bot token format"),
      chatId: z.string().regex(/^-?\d+$|^@\w+$/, "Invalid chat ID"),
      text: z.string().min(1).max(3000),
    }).parse(d),
  )
  .handler(async ({ data }) => {
    const res = await fetch(`https://api.telegram.org/bot${data.token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: data.chatId, text: data.text, parse_mode: "HTML" }),
    });
    const json: any = await res.json().catch(() => ({}));
    if (!json.ok) throw new Error(json.description ?? `Telegram error (${res.status})`);
    return { ok: true };
  });
