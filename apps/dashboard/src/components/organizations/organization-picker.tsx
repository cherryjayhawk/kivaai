"use client";
import { useState } from "react";
import { selectOrganization } from "@/app/organizations/actions";
import type { Organization } from "@/lib/organizations";
import { createClient } from "@/lib/supabase/client";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel, FieldGroup } from "@/components/ui/field";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";

export function OrganizationPicker({
  organizations,
}: {
  organizations: Organization[];
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function create(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const {
        data: { session },
      } = await createClient().auth.getSession();
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/organizations`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session?.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ name }),
        },
      );
      const data = await res.json();
      if (!res.ok)
        throw new Error(data.error || "Could not create organization");
      await selectOrganization(data.id);
    } catch (e) {
      if (e instanceof Error && e.message === "NEXT_REDIRECT") throw e;
      setError(e instanceof Error ? e.message : "Something went wrong");
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-6">
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {organizations.map((org) => (
          <Card key={org.id}>
            <CardHeader>
              <CardTitle>{org.name}</CardTitle>
              <CardDescription>Organization workspace</CardDescription>
            </CardHeader>
            <CardContent>
              <Badge variant="secondary">{org.plan}</Badge>
            </CardContent>
            <CardFooter>
              <form action={selectOrganization.bind(null, org.id)}>
                <Button type="submit" variant="outline">
                  Open workspace
                </Button>
              </form>
            </CardFooter>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Create an organization</CardTitle>
          <CardDescription>
            You become the owner. Invite your team after creating the workspace.
          </CardDescription>
        </CardHeader>
        <form onSubmit={create}>
          <CardContent>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="org-name">Organization name</FieldLabel>
                <Input
                  id="org-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  required
                  placeholder="Acme Indonesia"
                />
              </Field>
            </FieldGroup>
          </CardContent>
          <CardFooter className="mt-4">
            <Button type="submit" isDisabled={busy}>
              {busy ? "Creating…" : "Create organization"}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
