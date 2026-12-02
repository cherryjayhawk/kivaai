"use client";
import { useState, useEffect } from "react";
import { createClient } from "@/lib/supabase/client";
import { selectOrganization } from "@/app/organizations/actions";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Button, LinkButton } from "@/components/ui/button";
import { Alert, AlertDescription } from "@/components/ui/alert";
export function InvitationAcceptance() {
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState(false);
  useEffect(() => {
    const value =
      window.location.hash.slice(1) ||
      sessionStorage.getItem("kiva_invitation") ||
      "";
    setToken(value);
    if (value) sessionStorage.setItem("kiva_invitation", value);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);
  async function accept() {
    setBusy(true);
    setError("");
    try {
      const {
        data: { session },
      } = await createClient().auth.getSession();
      if (!session) {
        setLogin(true);
        setBusy(false);
        return;
      }
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/organizations/accept`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ token }),
        },
      );
      const data = await res.json();
      if (!res.ok)
        throw new Error(data.error || "Invitation could not be accepted");
      sessionStorage.removeItem("kiva_invitation");
      await selectOrganization(data.id);
    } catch (e) {
      if (e instanceof Error && e.message === "NEXT_REDIRECT") throw e;
      setError(e instanceof Error ? e.message : "Please retry");
      setBusy(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Join your team</CardTitle>
        <CardDescription>
          Sign in with the verified email address that received the invitation.
          Links expire after seven days.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {login ? (
          <LinkButton href="/login?next=/invitations/accept">
            Sign in to accept
          </LinkButton>
        ) : (
          <Button onPress={accept} isDisabled={busy || !token}>
            {busy ? "Joining…" : "Accept invitation"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
