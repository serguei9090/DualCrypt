import { AlertTriangle, CheckCircle2, Lock, Mail, Send, Server, Shield } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { useRuntimeCapabilities } from "../../../lib/capabilities";
import {
  loadSmtpConfig,
  type SmtpConfig,
  saveSmtpConfig,
  testSmtpConnection,
} from "../../../lib/tauri";
import { AlertBanner } from "../../ui/AlertBanner";
import { useAnnounce } from "../../ui/LiveAnnouncer";
import { StatusMessage } from "../../ui/StatusMessage";

export const SmtpPanel: React.FC = () => {
  const { supportsSmtp } = useRuntimeCapabilities();
  const announce = useAnnounce();

  const [smtp, setSmtp] = useState<SmtpConfig>({
    host: "smtp.example.com",
    port: 587,
    security: "starttls",
    username: "",
    password: "",
    from_name: "DualCrypt Security",
    from_email: "security-keys@company.com",
  });

  const [savedSuccess, setSavedSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [testRecipient, setTestRecipient] = useState("");
  const [isTesting, setIsTesting] = useState(false);
  const [testLog, setTestLog] = useState<{ success: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!supportsSmtp) return;
    async function load() {
      try {
        const existing = await loadSmtpConfig();
        if (existing) setSmtp(existing);
      } catch (err) {
        console.error("Failed to load SMTP config:", err);
      }
    }
    load();
  }, [supportsSmtp]);

  const handleSaveSmtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supportsSmtp) return;
    setSaveError(null);
    try {
      await saveSmtpConfig(smtp);
      setSavedSuccess(true);
      announce("SMTP server configuration saved successfully.");
      setTimeout(() => setSavedSuccess(false), 3000);
    } catch (err) {
      console.error("Failed to save SMTP config:", err);
      setSaveError(String(err));
    }
  };

  const handleTestConnection = async () => {
    if (!supportsSmtp || !testRecipient) return;
    setIsTesting(true);
    setTestLog(null);
    try {
      const res = await testSmtpConnection(smtp, testRecipient);
      setTestLog({ success: true, message: res });
    } catch (err) {
      setTestLog({ success: false, message: String(err) });
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800 pb-4 flex items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
            <Mail className="h-5 w-5 text-cyan-400" />
            <span>Email & SMTP Relay Service</span>
          </h3>
          <p className="text-xs text-slate-400 mt-1">
            Configure an enterprise mail server to directly dispatch encrypted .dkey shares and
            custodian credentials.
          </p>
        </div>

        {!supportsSmtp && (
          <span className="shrink-0 inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-950/40 px-2.5 py-1 text-[10px] font-mono font-semibold text-amber-300">
            <Lock className="h-3 w-3" />
            Desktop App Required
          </span>
        )}
      </div>

      {!supportsSmtp && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-4 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="text-xs font-bold text-amber-200">
              Desktop App Required for Direct SMTP Relay
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Web browsers cannot open raw TCP/TLS SMTP sockets, and DualCrypt refuses to store SMTP
              passwords in browser <code className="font-mono text-amber-200">localStorage</code>.
              Use the DualCrypt Desktop App or CLI to dispatch custodian keys via SMTP, or download
              PIN-protected key files and ZIP archives directly in browser mode.
            </p>
          </div>
        </div>
      )}

      <form onSubmit={handleSaveSmtp} className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="sm:col-span-2 space-y-1.5">
            <label htmlFor="smtp-host-input" className="text-xs font-semibold text-slate-300">
              SMTP Relay Host
            </label>
            <input
              id="smtp-host-input"
              type="text"
              required
              disabled={!supportsSmtp}
              value={smtp.host}
              onChange={(e) => setSmtp({ ...smtp, host: e.target.value })}
              placeholder="e.g. smtp.office365.com or mail.org.com"
              className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none font-mono disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="smtp-port-input" className="text-xs font-semibold text-slate-300">
              Port
            </label>
            <input
              id="smtp-port-input"
              type="number"
              required
              disabled={!supportsSmtp}
              value={smtp.port}
              onChange={(e) =>
                setSmtp({ ...smtp, port: Number.parseInt(e.target.value, 10) || 587 })
              }
              placeholder="587"
              className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none font-mono disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="smtp-security-select" className="text-xs font-semibold text-slate-300">
              Security Protocol
            </label>
            <select
              id="smtp-security-select"
              disabled={!supportsSmtp}
              value={smtp.security}
              onChange={(e) =>
                setSmtp({
                  ...smtp,
                  security: e.target.value as "tls" | "starttls" | "none",
                })
              }
              className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <option value="starttls">STARTTLS (Recommended / Port 587)</option>
              <option value="tls">Direct TLS / SSL (Port 465)</option>
              <option value="none">Plain / Internal Relay (Insecure)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="smtp-fromname-input" className="text-xs font-semibold text-slate-300">
              Sender Name
            </label>
            <input
              id="smtp-fromname-input"
              type="text"
              required
              disabled={!supportsSmtp}
              value={smtp.from_name}
              onChange={(e) => setSmtp({ ...smtp, from_name: e.target.value })}
              placeholder="DualCrypt Security"
              className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="smtp-fromemail-input" className="text-xs font-semibold text-slate-300">
              From Email Address
            </label>
            <input
              id="smtp-fromemail-input"
              type="email"
              required
              disabled={!supportsSmtp}
              value={smtp.from_email}
              onChange={(e) => setSmtp({ ...smtp, from_email: e.target.value })}
              placeholder="security-keys@company.com"
              className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none font-mono disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="smtp-username-input" className="text-xs font-semibold text-slate-300">
              SMTP Username / Login
            </label>
            <input
              id="smtp-username-input"
              type="text"
              disabled={!supportsSmtp}
              value={smtp.username}
              onChange={(e) => setSmtp({ ...smtp, username: e.target.value })}
              placeholder="relay-user or API key"
              className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none font-mono disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="smtp-password-input" className="text-xs font-semibold text-slate-300">
            SMTP Password / API Token
          </label>
          <input
            id="smtp-password-input"
            type="password"
            disabled={!supportsSmtp}
            value={smtp.password || ""}
            onChange={(e) => setSmtp({ ...smtp, password: e.target.value })}
            placeholder="••••••••••••••••••••••••"
            className="w-full rounded-xl border border-slate-700/80 bg-slate-950/80 px-3.5 py-2.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none font-mono disabled:opacity-50 disabled:cursor-not-allowed"
          />
        </div>

        <div className="flex items-center justify-between pt-2">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Lock className="h-3.5 w-3.5 text-cyan-400" />
            <span>
              {supportsSmtp
                ? "Credentials stored locally in workstation configuration vault"
                : "SMTP credentials are disabled in browser mode (Desktop App Required)"}
            </span>
          </div>

          <button
            type="submit"
            disabled={!supportsSmtp}
            className="inline-flex items-center gap-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 px-5 py-2.5 text-xs font-bold text-white shadow-lg shadow-cyan-600/20 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
          >
            <Server className="h-4 w-4" />
            <span>{supportsSmtp ? "Save SMTP Settings" : "Desktop App Required"}</span>
          </button>
        </div>

        {savedSuccess && (
          <div className="p-3 rounded-xl bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" />
            <span>SMTP Server configuration saved successfully.</span>
          </div>
        )}

        {saveError && (
          <AlertBanner className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/30 text-xs text-rose-300 font-mono">
            {saveError}
          </AlertBanner>
        )}
      </form>

      {/* Test Connection Box */}
      <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-300">
          <Mail className="h-4 w-4 text-teal-400" />
          <span>Verify SMTP Dispatch Pipeline</span>
        </div>
        <div className="flex gap-2">
          <input
            type="email"
            disabled={!supportsSmtp}
            value={testRecipient}
            onChange={(e) => setTestRecipient(e.target.value)}
            placeholder="recipient@enterprise.com"
            className="flex-1 rounded-xl border border-slate-800 bg-slate-900 px-3.5 py-2 text-xs text-slate-200 focus:border-teal-500 focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none font-mono disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <button
            type="button"
            onClick={handleTestConnection}
            disabled={!supportsSmtp || isTesting}
            className="inline-flex items-center gap-2 rounded-xl bg-teal-600 hover:bg-teal-500 px-4 py-2 text-xs font-bold text-white transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:outline-none"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{isTesting ? "Sending..." : "Test Send"}</span>
          </button>
        </div>

        {testLog && (
          <StatusMessage
            role="log"
            atomic={false}
            className={`p-3 rounded-xl border text-xs font-mono break-all flex items-start gap-2 ${
              testLog.success
                ? "bg-emerald-950/40 border-emerald-500/30 text-emerald-300"
                : "bg-rose-950/40 border-rose-500/30 text-rose-300"
            }`}
          >
            {testLog.success ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            ) : (
              <Shield className="h-4 w-4 shrink-0 mt-0.5" />
            )}
            <div>{testLog.message}</div>
          </StatusMessage>
        )}
      </div>
    </div>
  );
};
