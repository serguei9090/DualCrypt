import { AlertCircle, ArrowLeft, CheckCircle2 } from "lucide-react";
import type React from "react";
import { useCallback, useState } from "react";
import {
  type AirGapEnrollmentKey,
  AirGapFrameCollector,
} from "../../../../packages/shared-airgap/src/index";
import { saveEncryptedVaultKey } from "../lib/vaultStorage";
import { QrCameraScanner } from "./QrCameraScanner";

interface EnrollScannerProps {
  sessionKey: CryptoKey | null;
  salt: Uint8Array | null;
  theme: "dark" | "light";
  onBack: () => void;
  onEnrolledSuccess: () => void;
}

export const EnrollScanner: React.FC<EnrollScannerProps> = ({
  sessionKey,
  salt,
  theme,
  onBack,
  onEnrolledSuccess,
}) => {
  const [enrolledKey, setEnrolledKey] = useState<AirGapEnrollmentKey | null>(null);
  const [showManualInput, setShowManualInput] = useState(false);
  const [manualInput, setManualInput] = useState("");
  const [manualError, setManualError] = useState<string | null>(null);

  const handleKeyScanned = useCallback(
    async (key: AirGapEnrollmentKey) => {
      if (sessionKey && salt) {
        await saveEncryptedVaultKey(key, sessionKey, salt);
      }
      setEnrolledKey(key);
      setTimeout(() => {
        onEnrolledSuccess();
      }, 1200);
    },
    [sessionKey, salt, onEnrolledSuccess],
  );

  const parseManualEnrollmentKey = (rawInput: string): AirGapEnrollmentKey | null => {
    const trimmed = rawInput.trim();
    if (!trimmed) return null;

    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as Partial<AirGapEnrollmentKey>;
        if (
          parsed.protocol === "DENC-AIRGAP-V1" &&
          parsed.type === "ENROLL_KEY" &&
          typeof parsed.fileName === "string" &&
          typeof parsed.custodianId === "number" &&
          typeof parsed.custodianLabel === "string"
        ) {
          return parsed as AirGapEnrollmentKey;
        }
      } catch {
        return null;
      }
    }

    const lines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.some((line) => line.startsWith("DENC1|"))) {
      const collector = new AirGapFrameCollector<AirGapEnrollmentKey>();
      for (const line of lines) {
        const progress = collector.addFrame(line);
        if (progress.completed && progress.payload?.type === "ENROLL_KEY") {
          return progress.payload;
        }
      }
    }

    return null;
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setManualError(null);
    const parsed = parseManualEnrollmentKey(manualInput);
    if (!parsed) {
      setManualError(
        "Invalid enrollment payload. Paste a DENC-AIRGAP-V1 ENROLL_KEY JSON or complete DENC1 frame sequence.",
      );
      return;
    }
    setShowManualInput(false);
    setManualInput("");
    await handleKeyScanned(parsed);
  };

  return (
    <div className="w-full space-y-4 animate-in fade-in">
      <button
        type="button"
        onClick={onBack}
        className={`inline-flex items-center gap-1.5 text-xs font-mono mb-1 transition-colors cursor-pointer rounded-lg px-2 py-1 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
          theme === "dark"
            ? "text-slate-400 hover:text-white"
            : "text-slate-500 hover:text-slate-900"
        }`}
      >
        <ArrowLeft className="w-3.5 h-3.5" /> Back to Vault
      </button>

      <div className="text-center space-y-1">
        <h2 className={`text-sm font-bold ${theme === "dark" ? "text-white" : "text-slate-900"}`}>
          Scan Key from Desktop Screen
        </h2>
        <p
          className={`text-[11px] max-w-xs mx-auto ${
            theme === "dark" ? "text-slate-400" : "text-slate-500"
          }`}
        >
          Point camera at the rotating QR code on the desktop Encrypt Complete dialog.
        </p>
      </div>

      {enrolledKey ? (
        <div
          className={`w-full max-w-[320px] aspect-square rounded-2xl border-2 p-6 flex flex-col items-center justify-center text-center space-y-3 mx-auto shadow-xl ${
            theme === "dark"
              ? "border-emerald-500/40 bg-emerald-950/20 text-white"
              : "border-emerald-500 bg-emerald-50 text-slate-900"
          }`}
        >
          <CheckCircle2 className="w-12 h-12 text-emerald-400 animate-bounce" />
          <div>
            <div className="text-sm font-bold">Key Enrolled Successfully!</div>
            <div className="text-xs text-emerald-400 font-mono mt-1">
              {enrolledKey.fileName} — Custodian #{enrolledKey.custodianId}
            </div>
          </div>
        </div>
      ) : showManualInput ? (
        <form
          onSubmit={handleManualSubmit}
          className={`w-full max-w-[320px] mx-auto rounded-2xl border p-4 space-y-3 ${
            theme === "dark"
              ? "border-slate-800 bg-slate-950/80 text-white"
              : "border-slate-300 bg-white text-slate-900 shadow-sm"
          }`}
        >
          <div className="space-y-1.5">
            <label
              htmlFor="manual-enroll-input"
              className={`text-xs font-bold block ${
                theme === "dark" ? "text-slate-200" : "text-slate-800"
              }`}
            >
              Paste Enrollment Key Payload (JSON or DENC1 Frames)
            </label>
            <p className={`text-[11px] ${theme === "dark" ? "text-slate-400" : "text-slate-500"}`}>
              Paste the desktop enrollment key JSON or frame lines to enroll without a camera.
            </p>
            <textarea
              id="manual-enroll-input"
              rows={5}
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder='{"protocol":"DENC-AIRGAP-V1","type":"ENROLL_KEY",...}'
              className={`w-full text-xs font-mono rounded-xl border p-2.5 resize-none focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                theme === "dark"
                  ? "border-slate-700 bg-slate-900 text-white placeholder-slate-500"
                  : "border-slate-300 bg-slate-50 text-slate-900 placeholder-slate-400"
              }`}
            />
          </div>

          {manualError && (
            <div
              role="alert"
              className="p-2.5 rounded-xl border border-rose-500/30 bg-rose-950/20 text-rose-400 text-[11px] font-mono flex items-start gap-2"
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{manualError}</span>
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setManualError(null);
                setShowManualInput(false);
              }}
              className={`flex-1 py-2 rounded-xl border text-xs font-semibold cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                theme === "dark"
                  ? "border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-300"
                  : "border-slate-300 bg-slate-100 hover:bg-slate-200 text-slate-700"
              }`}
            >
              Back to Camera
            </button>
            <button
              type="submit"
              className="flex-1 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black text-xs font-bold shadow-md cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
            >
              Enroll Key
            </button>
          </div>
        </form>
      ) : (
        <QrCameraScanner<AirGapEnrollmentKey>
          onCompleted={handleKeyScanned}
          targetDescription="Scanning Enrollment Key Stream..."
          onManualInput={() => {
            setManualError(null);
            setShowManualInput(true);
          }}
          manualInputLabel="Paste Enrollment Key Manually"
        />
      )}
    </div>
  );
};
