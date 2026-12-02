"use client";
import { useState } from "react";
import { useOrganization, allowed } from "./organization-context";
import { organizationFetch } from "@/lib/organization-api-client";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Alert, AlertDescription } from "@/components/ui/alert";
export function ReplyComposer({
  sessionId,
  onSent,
}: {
  sessionId: string;
  onSent: () => void;
}) {
  const org = useOrganization();
  const [content, setContent] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!allowed(org, "conversations.reply")) return null;
  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const {
        data: { session },
      } = await createClient().auth.getSession();
      const res = await organizationFetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/dashboard/conversations/${sessionId}/reply`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session?.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ content }),
        },
      );
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Reply failed");
      }
      setContent("");
      onSent();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Reply failed");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="flex flex-col gap-3 border-t bg-background p-4"
      onSubmit={send}
    >
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="team-reply">Balas sebagai merchant</FieldLabel>
          <Input
            id="team-reply"
            value={content}
            maxLength={4000}
            required
            onChange={(e) => setContent(e.target.value)}
            placeholder="Tulis balasan untuk pembeli…"
          />
        </Field>
      </FieldGroup>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">
          Balasan merchant akan tampil di widget dan menjeda balasan AI.
        </p>
        <Button type="submit" isDisabled={busy || !content.trim()}>
          {busy ? "Mengirim…" : "Kirim balasan"}
        </Button>
      </div>
    </form>
  );
}
