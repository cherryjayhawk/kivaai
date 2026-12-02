"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Organization } from "@/lib/organizations";
import { organizationFetch } from "@/lib/organization-api-client";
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
import {
  Field,
  FieldLabel,
  FieldGroup,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Table,
  TableHeader,
  TableRow,
  TableHead,
  TableBody,
  TableCell,
} from "@/components/ui/table";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { gooeyToast } from "@/components/ui/goey-toaster";

type Role = {
  id: string;
  name: string;
  permissions: string[];
  system_role: boolean;
};
type Member = {
  user_id: string;
  email: string;
  name: string;
  role_ids: string[];
  status: "active" | "suspended";
};
type Invite = {
  id: string;
  email: string;
  role_ids: string[];
  expires_at: string;
};
type Change = (data: Record<string, unknown>) => Promise<void>;
function RoleChoices({
  roles,
  value,
  onChange,
  id,
}: {
  roles: Role[];
  value: string[];
  onChange: (ids: string[]) => void;
  id: string;
}) {
  return (
    <FieldSet>
      <FieldLegend variant="label">Roles</FieldLegend>
      <div className="flex flex-wrap gap-3">
        {roles.map((role) => (
          <Field key={role.id} orientation="horizontal">
            <input
              id={`${id}-${role.id}`}
              type="checkbox"
              checked={value.includes(role.id)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...value, role.id]
                    : value.filter((r) => r !== role.id),
                )
              }
            />
            <FieldLabel htmlFor={`${id}-${role.id}`}>{role.name}</FieldLabel>
          </Field>
        ))}
      </div>
    </FieldSet>
  );
}
function MemberRow({
  member,
  roles,
  canEdit,
  onChange,
  busy,
  isOwner,
}: {
  member: Member;
  roles: Role[];
  canEdit: boolean;
  onChange: Change;
  busy: boolean;
  isOwner: boolean;
}) {
  const [ids, setIds] = useState(member.role_ids);
  const [status, setStatus] = useState(member.status);
  return (
    <TableRow id={member.user_id} textValue={member.email}>
      <TableCell>
        <div className="font-medium">{member.name || member.email}</div>
        <div className="text-muted-foreground">{member.email}</div>
      </TableCell>
      <TableCell>
        {isOwner ? (
          <Badge>Owner</Badge>
        ) : canEdit ? (
          <details>
            <summary className="cursor-pointer">
              {ids
                .map((id) => roles.find((r) => r.id === id)?.name)
                .filter(Boolean)
                .join(", ") || "Select roles"}
            </summary>
            <div className="mt-3">
              <RoleChoices
                id={member.user_id}
                roles={roles}
                value={ids}
                onChange={setIds}
              />
            </div>
          </details>
        ) : (
          member.role_ids.map((id) => (
            <Badge variant="secondary" key={id}>
              {roles.find((r) => r.id === id)?.name}
            </Badge>
          ))
        )}
      </TableCell>
      <TableCell>
        {canEdit ? (
          <NativeSelect
            aria-label={`Access for ${member.email}`}
            value={status}
            onChange={(e) => setStatus(e.target.value as Member["status"])}
          >
            <NativeSelectOption value="active">Active</NativeSelectOption>
            <NativeSelectOption value="suspended">Suspended</NativeSelectOption>
          </NativeSelect>
        ) : (
          <Badge variant="outline">{member.status}</Badge>
        )}
      </TableCell>
      <TableCell>
        {canEdit && (
          <Button
            size="sm"
            variant="outline"
            isDisabled={busy || !ids.length}
            onPress={() =>
              void onChange({
                action: "member",
                user_id: member.user_id,
                role_ids: ids,
                status,
              })
            }
          >
            Save access
          </Button>
        )}
      </TableCell>
    </TableRow>
  );
}
export function OrganizationTeam({
  organization,
  userId,
  members,
  roles,
  invitations,
  permissionCatalog,
}: {
  organization: Organization;
  userId: string;
  members: Member[];
  roles: Role[];
  invitations: Invite[];
  permissionCatalog: string[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [email, setEmail] = useState("");
  const [inviteRoles, setInviteRoles] = useState<string[]>([]);
  const [roleId, setRoleId] = useState("");
  const [roleName, setRoleName] = useState("");
  const [permissions, setPermissions] = useState<string[]>([]);
  const [name, setName] = useState(organization.name);
  const [target, setTarget] = useState("");
  const [transferConfirmed, setTransferConfirmed] = useState(false);
  const [removeTarget, setRemoveTarget] = useState("");
  const can = (p: string) =>
    organization.permissions.includes("*") ||
    organization.permissions.includes(p);
  const grantableRoles = roles.filter(
    (r) => can("*") || r.permissions.every((p) => can(p)),
  );
  async function change(data: Record<string, unknown>) {
    setBusy(true);
    setError("");
    try {
      const {
        data: { session },
      } = await createClient().auth.getSession();
      const res = await organizationFetch(
        `${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3002"}/v1/organizations/current/manage`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${session?.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(data),
        },
      );
      const result = await res.json();
      if (!res.ok)
        throw new Error(result.error || "Could not save this change");
      if (result.invitationToken) {
        setLink(
          `${window.location.origin}/invitations/accept#${result.invitationToken}`,
        );
        setEmail("");
      }
      gooeyToast.success(
        data.action === "invite"
          ? "Invitation link created"
          : "Organization updated",
      );
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please retry");
    } finally {
      setBusy(false);
    }
  }
  function chooseRole(id: string) {
    setRoleId(id);
    const role = roles.find((r) => r.id === id);
    setRoleName(role?.name || "");
    setPermissions(role?.permissions || []);
  }
  const effective = [
    ...new Set(
      inviteRoles.flatMap(
        (id) => roles.find((r) => r.id === id)?.permissions || [],
      ),
    ),
  ];
  return (
    <div className="flex max-w-6xl flex-col gap-6">
      <div>
        <p className="text-sm text-muted-foreground">ORGANIZATION SETTINGS</p>
        <h1 className="text-3xl font-semibold tracking-tight">
          Your team, working together.
        </h1>
        <p className="mt-2 text-muted-foreground">
          Manage access to {organization.name}. Products, documents,
          conversations, and billing stay with the organization.
        </p>
      </div>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {can("organization.update") && (
        <Card>
          <CardHeader>
            <CardTitle>Organization</CardTitle>
            <CardDescription>
              The name your team sees across the workspace.
            </CardDescription>
          </CardHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void change({ action: "rename", name });
            }}
          >
            <CardContent>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="organization-name">Name</FieldLabel>
                  <Input
                    id="organization-name"
                    required
                    maxLength={80}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </Field>
              </FieldGroup>
            </CardContent>
            <CardFooter className="mt-4">
              <Button type="submit" variant="outline" isDisabled={busy}>
                Save name
              </Button>
            </CardFooter>
          </form>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>
            Members <Badge variant="secondary">{members.length}</Badge>
          </CardTitle>
          <CardDescription>
            Roles combine their permissions. Suspended members cannot access
            this organization.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table aria-label="Organization members">
            <TableHeader>
              <TableHead isRowHeader>Member</TableHead>
              <TableHead>Roles</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Actions</TableHead>
            </TableHeader>
            <TableBody>
              {members.map((m) => (
                <MemberRow
                  key={`${m.user_id}-${m.status}-${m.role_ids.join()}`}
                  member={m}
                  roles={grantableRoles}
                  busy={busy}
                  isOwner={m.user_id === organization.ownerId}
                  canEdit={
                    can("team.update") &&
                    m.user_id !== userId &&
                    m.user_id !== organization.ownerId
                  }
                  onChange={change}
                />
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {can("team.invite") && (
        <Card>
          <CardHeader>
            <CardTitle>Invite a teammate</CardTitle>
            <CardDescription>
              Create a private link for a verified email address. It expires in
              seven days; share it with that person.
            </CardDescription>
          </CardHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void change({ action: "invite", email, role_ids: inviteRoles });
            }}
          >
            <CardContent className="flex flex-col gap-4">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="invite-email">Email address</FieldLabel>
                  <Input
                    id="invite-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="teammate@company.com"
                  />
                </Field>
                <RoleChoices
                  id="invite"
                  roles={grantableRoles}
                  value={inviteRoles}
                  onChange={setInviteRoles}
                />
              </FieldGroup>
              <p className="text-sm text-muted-foreground">
                Effective permissions:{" "}
                {effective.includes("*")
                  ? "All organization permissions, except ownership transfer"
                  : effective.join(", ") || "Select at least one role"}
              </p>
              {link && (
                <Alert>
                  <AlertDescription>
                    <span>Link created. No email has been sent.</span>
                    <Input aria-label="Invitation link" readOnly value={link} />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onPress={() =>
                        void navigator.clipboard
                          .writeText(link)
                          .then(() => gooeyToast.success("Link copied"))
                          .catch(() =>
                            setError(
                              "Copy failed. Select and copy the link manually.",
                            ),
                          )
                      }
                    >
                      Copy link
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
            </CardContent>
            <CardFooter className="mt-4">
              <Button type="submit" isDisabled={busy || !inviteRoles.length}>
                Create invitation link
              </Button>
            </CardFooter>
          </form>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Pending invitations</CardTitle>
          <CardDescription>
            Creating a new invitation for the same email invalidates its
            previous link.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {invitations.length ? (
            <Table aria-label="Pending invitations">
              <TableHeader>
                <TableHead isRowHeader>Email</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead>Action</TableHead>
              </TableHeader>
              <TableBody>
                {invitations.map((inv) => (
                  <TableRow key={inv.id} id={inv.id} textValue={inv.email}>
                    <TableCell>{inv.email}</TableCell>
                    <TableCell>
                      {new Date(inv.expires_at).toLocaleDateString()}
                    </TableCell>
                    <TableCell>
                      {can("team.invite") && (
                        <Button
                          variant="outline"
                          size="sm"
                          isDisabled={busy}
                          onPress={() =>
                            void change({ action: "revoke", id: inv.id })
                          }
                        >
                          Revoke invitation
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">
              No pending invitations.
            </p>
          )}
        </CardContent>
      </Card>
      {can("roles.manage") && (
        <Card>
          <CardHeader>
            <CardTitle>Roles & permissions</CardTitle>
            <CardDescription>
              Create a role for the exact responsibilities your teammate needs.
              System roles are fixed.
            </CardDescription>
          </CardHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void change({
                action: "role",
                ...(roleId ? { id: roleId } : {}),
                name: roleName,
                permissions,
              });
            }}
          >
            <CardContent>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="role-select">Role</FieldLabel>
                  <NativeSelect
                    id="role-select"
                    value={roleId}
                    onChange={(e) => chooseRole(e.target.value)}
                  >
                    <NativeSelectOption value="">
                      Create custom role
                    </NativeSelectOption>
                    {roles
                      .filter((r) => !r.system_role)
                      .map((r) => (
                        <NativeSelectOption key={r.id} value={r.id}>
                          {r.name}
                        </NativeSelectOption>
                      ))}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel htmlFor="role-name">Role name</FieldLabel>
                  <Input
                    id="role-name"
                    required
                    maxLength={80}
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    placeholder="Content editor"
                  />
                </Field>
                <FieldSet>
                  <FieldLegend>Permissions</FieldLegend>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {permissionCatalog
                      .filter((p) => can(p))
                      .map((p) => (
                        <Field orientation="horizontal" key={p}>
                          <input
                            id={`permission-${p}`}
                            type="checkbox"
                            checked={permissions.includes(p)}
                            onChange={(e) =>
                              setPermissions(
                                e.target.checked
                                  ? [...permissions, p]
                                  : permissions.filter((value) => value !== p),
                              )
                            }
                          />
                          <FieldLabel htmlFor={`permission-${p}`}>
                            {p.replaceAll(".", " · ").replaceAll("_", " ")}
                          </FieldLabel>
                        </Field>
                      ))}
                  </div>
                </FieldSet>
              </FieldGroup>
            </CardContent>
            <CardFooter className="mt-4 gap-3">
              <Button type="submit" isDisabled={busy}>
                Save role
              </Button>
              {roleId && (
                <Button
                  variant="destructive"
                  isDisabled={busy}
                  onPress={() =>
                    void change({ action: "delete_role", id: roleId })
                  }
                >
                  Delete unassigned role
                </Button>
              )}
            </CardFooter>
          </form>
        </Card>
      )}
      {can("team.remove") && (
        <Card>
          <CardHeader>
            <CardTitle>Remove access</CardTitle>
            <CardDescription>
              Removes membership only. Organization data and the person’s other
              organizations remain intact.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="remove-member">
                  Member to remove
                </FieldLabel>
                <NativeSelect
                  id="remove-member"
                  value={removeTarget}
                  onChange={(e) => setRemoveTarget(e.target.value)}
                >
                  <NativeSelectOption value="">
                    Select member
                  </NativeSelectOption>
                  {members
                    .filter(
                      (m) =>
                        m.user_id !== userId &&
                        m.user_id !== organization.ownerId,
                    )
                    .map((m) => (
                      <NativeSelectOption key={m.user_id} value={m.user_id}>
                        {m.email}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              </Field>
            </FieldGroup>
          </CardContent>
          <CardFooter>
            <Button
              variant="destructive"
              isDisabled={busy || !removeTarget}
              onPress={() =>
                void change({ action: "remove", user_id: removeTarget })
              }
            >
              Remove member
            </Button>
          </CardFooter>
        </Card>
      )}
      {organization.ownerId === userId && (
        <Card>
          <CardHeader>
            <CardTitle>Transfer ownership</CardTitle>
            <CardDescription>
              The selected active member becomes the owner. You remain an
              administrator.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="new-owner">New owner</FieldLabel>
                <NativeSelect
                  id="new-owner"
                  value={target}
                  onChange={(e) => {
                    setTarget(e.target.value);
                    setTransferConfirmed(false);
                  }}
                >
                  <NativeSelectOption value="">
                    Select member
                  </NativeSelectOption>
                  {members
                    .filter(
                      (m) => m.user_id !== userId && m.status === "active",
                    )
                    .map((m) => (
                      <NativeSelectOption key={m.user_id} value={m.user_id}>
                        {m.email}
                      </NativeSelectOption>
                    ))}
                </NativeSelect>
              </Field>
              <Field orientation="horizontal">
                <input
                  id="transfer-confirm"
                  type="checkbox"
                  checked={transferConfirmed}
                  onChange={(e) => setTransferConfirmed(e.target.checked)}
                />
                <FieldLabel htmlFor="transfer-confirm">
                  I understand that I will no longer be the organization owner.
                </FieldLabel>
              </Field>
            </FieldGroup>
          </CardContent>
          <CardFooter>
            <Button
              variant="destructive"
              isDisabled={busy || !target || !transferConfirmed}
              onPress={() =>
                void change({ action: "transfer", user_id: target })
              }
            >
              Transfer ownership
            </Button>
          </CardFooter>
        </Card>
      )}
    </div>
  );
}
