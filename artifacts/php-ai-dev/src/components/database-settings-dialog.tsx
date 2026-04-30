import { useEffect, useState } from "react";
import { Database, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type Driver = "sqlite" | "mysql" | "pgsql";

interface DBConfig {
  driver: Driver;
  host?: string;
  port?: number;
  name?: string;
  user?: string;
  pass?: string;
}

interface Props {
  projectId: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}

const defaultPort: Record<Driver, number> = { sqlite: 0, mysql: 3306, pgsql: 5432 };

export function DatabaseSettingsDialog({ projectId, open, onOpenChange, onSaved }: Props) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cfg, setCfg] = useState<DBConfig>({ driver: "sqlite" });

  useEffect(() => {
    if (!open) return;
    setError(null);
    setLoading(true);
    fetch(`/api/projects/${projectId}/database`)
      .then((r) => r.json())
      .then((data) => setCfg(data.config ?? { driver: "sqlite" }))
      .catch(() => setError("Failed to load database settings"))
      .finally(() => setLoading(false));
  }, [open, projectId]);

  const update = (patch: Partial<DBConfig>) => setCfg((c) => ({ ...c, ...patch }));

  const handleDriverChange = (driver: Driver) => {
    setCfg((c) => ({
      driver,
      host: c.host ?? (driver !== "sqlite" ? "127.0.0.1" : ""),
      port: c.port && c.port !== defaultPort[c.driver] ? c.port : defaultPort[driver] || undefined,
      name: c.name ?? "",
      user: c.user ?? "",
      pass: c.pass ?? "",
    }));
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/database`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cfg),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || "Failed to save database settings");
      }
      onSaved?.();
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Database size={18} className="text-primary" />
            Database Settings
          </DialogTitle>
          <DialogDescription>
            Choose where the live preview connects. SQLite works out of the box; MySQL/PostgreSQL connect to a remote host.
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="py-12 flex justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-4 py-2">
            <div>
              <Label className="text-xs uppercase tracking-wider text-muted-foreground">Driver</Label>
              <div className="grid grid-cols-3 gap-2 mt-2">
                {(["sqlite", "mysql", "pgsql"] as Driver[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => handleDriverChange(d)}
                    className={`px-3 py-2 rounded-md text-sm font-mono border transition-colors ${
                      cfg.driver === d
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-background hover:bg-muted/50"
                    }`}
                  >
                    {d === "sqlite" ? "SQLite" : d === "mysql" ? "MySQL" : "PostgreSQL"}
                  </button>
                ))}
              </div>
            </div>

            {cfg.driver === "sqlite" ? (
              <div className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
                SQLite is file-based and runs entirely inside the preview container at{" "}
                <code className="text-primary">data/database.sqlite</code>. No connection details required.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2 sm:col-span-1">
                  <Label htmlFor="db-host" className="text-xs">Host</Label>
                  <Input
                    id="db-host"
                    placeholder="127.0.0.1 or db.example.com"
                    value={cfg.host ?? ""}
                    onChange={(e) => update({ host: e.target.value })}
                  />
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <Label htmlFor="db-port" className="text-xs">Port</Label>
                  <Input
                    id="db-port"
                    type="number"
                    placeholder={String(defaultPort[cfg.driver])}
                    value={cfg.port ?? ""}
                    onChange={(e) => update({ port: e.target.value ? Number(e.target.value) : undefined })}
                  />
                </div>
                <div className="col-span-2">
                  <Label htmlFor="db-name" className="text-xs">Database name</Label>
                  <Input
                    id="db-name"
                    placeholder="my_app_db"
                    value={cfg.name ?? ""}
                    onChange={(e) => update({ name: e.target.value })}
                  />
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <Label htmlFor="db-user" className="text-xs">User</Label>
                  <Input
                    id="db-user"
                    autoComplete="off"
                    value={cfg.user ?? ""}
                    onChange={(e) => update({ user: e.target.value })}
                  />
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <Label htmlFor="db-pass" className="text-xs">Password</Label>
                  <Input
                    id="db-pass"
                    type="password"
                    autoComplete="new-password"
                    placeholder={cfg.pass === "********" ? "(unchanged)" : ""}
                    value={cfg.pass === "********" ? "" : cfg.pass ?? ""}
                    onChange={(e) => update({ pass: e.target.value })}
                  />
                </div>
                <div className="col-span-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-2.5 text-[11px] text-amber-200/80">
                  The remote database must be reachable from this preview server. Whitelist this host's
                  outbound IP and ensure the database accepts external connections.
                </div>
              </div>
            )}

            {error && (
              <div className="text-xs text-destructive bg-destructive/10 border border-destructive/30 rounded p-2">
                {error}
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={handleSave} disabled={saving || loading} className="gap-2">
            {saving && <Loader2 size={14} className="animate-spin" />}
            Save & Apply
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
