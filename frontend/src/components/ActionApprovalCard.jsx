import { ServiceLogo } from "./extensions/ServiceLogo.jsx";
import { useEffect, useRef, useState } from "react";
import { Check, X, Lock, AlertCircle, AlertTriangle } from "lucide-react";
import { api } from "../api.js";
import { actionPreviewRows, approvalRequestBody, approveLabel } from "./action-preview.js";
import { failureText, failureTitle, operationKind, serviceName, unknownOutcomeText } from "./action-failure-copy.js";
import { FOUND_LABEL, NOT_FOUND_LABEL, NOT_UPLOADED_CONFIRM, UNKNOWN_TITLE, canReconcile, settledText, unknownBody } from "./upload-recovery-copy.js";

function providerFileLink(result) {
  const raw = result?.webViewLink || result?.url || result?.documentUrl;
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && (url.hostname === "drive.google.com" || url.hostname === "docs.google.com")) return url.href;
  } catch { /* ignore untrusted links */ }
  return null;
}

function Details({ action }) {
  return <dl className="action-approval-card__drive">{actionPreviewRows(action).map(item =>
    <div key={item.label}><dt>{item.label}</dt><dd>{item.kind === "code" ? <pre className="action-approval-card__code">{item.value}</pre> : item.value}</dd></div>
  )}</dl>;
}

export function ActionApprovalCard({ pendingAction, onResolved }) {
  const [loading, setLoading] = useState(false);
  const [action, setAction] = useState(pendingAction);
  const [error, setError] = useState("");
  const [confirmingNotUploaded, setConfirmingNotUploaded] = useState(false);

  const busy = useRef(false);
  useEffect(() => {
    if (!pendingAction?.id) return;
    let cancelled = false, timer;
    const refresh = async () => {
      clearTimeout(timer);
      if (busy.current || cancelled) return;
      try {
        const { action: current } = await api(`/api/connectors/actions/${pendingAction.id}`);
        if (!cancelled && !busy.current && current) {
          setError("");
          setAction(prev => ["loading", "pending", "in_progress"].includes(prev.status) ? current : prev);
          if (current.status === "in_progress") timer = setTimeout(refresh, 2500);
        }
      } catch { if (!cancelled) setError("Couldn’t refresh the action. Reopen this conversation to check its status."); }
    };
    if (action.status === "in_progress") timer = setTimeout(refresh, 2500);
    else void refresh();
    window.addEventListener("online", refresh);
    return () => { cancelled = true; clearTimeout(timer); window.removeEventListener("online", refresh); };
  }, [pendingAction?.id, action?.status === "in_progress"]);

  if (!action) return null;
  const status = action.status || "pending";

  if (status === "loading") return <p role="status">{error || "Checking action status…"}</p>;
  const email = ["gmail_send_email", "outlook_send_mail"].includes(action.toolName);
  const outlook = action.toolName === "outlook_send_mail";
  const logo = email && <ServiceLogo serviceId={outlook ? "outlook" : "gmail"} size={21} />;
  const applyServerAction = (next) => {
    if (!next) return;
    setAction(next);
    if (next.status === "completed" || next.status === "discarded" || next.status === "failed" || next.status === "uncertain" || next.status === "expired") {
      onResolved?.(next);
    }
  };

  const handleApprove = async () => {
    if (busy.current || status !== "pending") return;
    busy.current = true;
    try {
      setLoading(true);
      setError("");
      const res = await api(`/api/connectors/actions/${action.id}/approve`, { method: "POST", body: approvalRequestBody(action) });
      applyServerAction(res.action);
    } catch (err) {
      if (err.action) applyServerAction(err.action);
      else setError(err.message || "Failed to approve action.");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  };

  const handleDiscard = async () => {
    if (busy.current || status !== "pending") return;
    busy.current = true;
    try {
      setLoading(true);
      setError("");
      const res = await api(`/api/connectors/actions/${action.id}/discard`, { method: "POST" });
      applyServerAction(res.action || { ...action, status: "discarded" });
    } catch (err) {
      if (err.action) applyServerAction(err.action);
      else setError(err.message || "Failed to discard action.");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  };

  const handleReconcile = async (outcome) => {
    if (loading || !canReconcile(action)) return;
    try {
      setLoading(true);
      setError("");
      const res = await api(`/api/connectors/actions/${action.id}/reconcile`, { method: "POST", body: JSON.stringify({ outcome }) });
      setConfirmingNotUploaded(false);
      applyServerAction(res.action);
    } catch (err) {
      setError(err.message || "Couldn't record that. Nothing was changed.");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  };

  const settled = settledText(action);
  if (status === "completed" && settled) {
    return (
      <div className="action-approval-card action-approval-card--approved" role="status">
        <div className="action-approval-card__status-row">
          <Check size={16} className="action-approval-card__icon--success" />
          <strong>{settled.title}</strong>
        </div>
        <p className="action-approval-card__result-text">{settled.body}</p>
      </div>
    );
  }

  if (status === "completed") {
    const title = outlook ? "Outlook accepted the email" : email ? "Email sent" : operationKind(action) === "email_draft" ? "Draft saved" :
      action.toolName === "google_drive_upload_file" ? "File uploaded" : "Action completed";
    const link = providerFileLink(action.result);
    return (
      <div className="action-approval-card action-approval-card--approved">
        <details>
          <summary>{logo || <Check size={16} />} <strong>{title}</strong></summary>
          {outlook && <p>Sent Items and recipient delivery haven’t been verified.</p>}
          {action.executedAt && <time dateTime={action.executedAt}>{new Date(action.executedAt).toLocaleString()}</time>}
          <Details action={action} />
          {link && <a className="link" href={link} target="_blank" rel="noopener noreferrer">Open in Google Drive</a>}
        </details>
        {action.result?.deduped && <p>This exact request was already handled. It wasn’t repeated.</p>}
      </div>
    );
  }

  if (status === "discarded") {
    return (
      <div className="action-approval-card action-approval-card--discarded" role="status">
        <div className="action-approval-card__status-row">
          <X size={16} className="action-approval-card__icon--declined" />
          <span>Action discarded. No external changes were made.</span>
        </div>
      </div>
    );
  }

  if (status === "failed" && settled) {
    return (
      <div className="action-approval-card action-approval-card--failed" role="status">
        <div className="action-approval-card__status-row">
          <AlertCircle size={16} />
          <strong>{settled.title}</strong>
        </div>
        <p className="action-approval-card__result-text">{settled.body}</p>
      </div>
    );
  }

  if (status === "failed" || status === "expired") {
    return (
      <div className="action-approval-card action-approval-card--failed" role="alert">
        <div className="action-approval-card__status-row">
          <AlertCircle size={16} />
          <strong>{status === "expired" ? "Approval expired" : failureTitle(action)}</strong>
        </div>
        <p className="action-approval-card__result-text">{status === "expired" ? "This request expired before approval. Nothing was sent." : failureText(action)}</p>
      </div>
    );
  }

  if (status === "uncertain") {
    const recoverable = canReconcile(action);
    const unknown = unknownBody(action);
    return (
      <div className="action-approval-card action-approval-card--uncertain" role="alert">
        <div className="action-approval-card__status-row">
          <AlertCircle size={16} />
          <strong>{recoverable ? UNKNOWN_TITLE : unknownOutcomeText(action).title}</strong>
        </div>
        {recoverable ? (
          <>
            <p className="action-approval-card__result-text">{unknown.summary}</p>
            <p className="action-approval-card__result-text"><strong>{unknown.warning}</strong></p>
            <ol className="action-approval-card__steps">
              {unknown.steps.map((step) => <li key={step}>{step}</li>)}
            </ol>
            {error && (
              <div className="action-approval-card__error" role="alert">
                <AlertCircle size={14} />
                <span>{error}</span>
              </div>
            )}
            {confirmingNotUploaded ? (
              <div className="action-approval-card__confirm" role="group" aria-label={NOT_UPLOADED_CONFIRM.title}>
                <p className="action-approval-card__result-text"><strong>{NOT_UPLOADED_CONFIRM.title}</strong> {NOT_UPLOADED_CONFIRM.body}</p>
                <div className="action-approval-card__actions">
                  <button type="button" className="btn btn--primary btn--sm" disabled={loading} onClick={() => handleReconcile("not_uploaded")}>{NOT_UPLOADED_CONFIRM.confirm}</button>
                  <button type="button" className="btn btn--quiet btn--sm" disabled={loading} onClick={() => setConfirmingNotUploaded(false)}>{NOT_UPLOADED_CONFIRM.cancel}</button>
                </div>
              </div>
            ) : (
              <div className="action-approval-card__actions">
                <button type="button" className="btn btn--primary btn--sm" disabled={loading} onClick={() => handleReconcile("uploaded")}>{FOUND_LABEL}</button>
                <button type="button" className="btn btn--quiet btn--sm" disabled={loading} onClick={() => setConfirmingNotUploaded(true)}>{NOT_FOUND_LABEL}</button>
              </div>
            )}
          </>
        ) : (
          <p className="action-approval-card__result-text">
            {unknownOutcomeText(action).body}
          </p>
        )}
      </div>
    );
  }

  // A destructive action (it sends to other people, deletes, moves money or changes permissions) is shown on its own kind of card, every time.
  const destructive = action.risk === "destructive";
  const processing = status === "in_progress" || loading;
  const rows = actionPreviewRows(action);
  return (
    <div className={`action-approval-card${destructive ? " action-approval-card--destructive" : ""}`} role="alertdialog" aria-labelledby={`action-title-${action.id}`}>
      <div className="action-approval-card__header">
        <div className="action-approval-card__badge">
          {logo || (destructive ? <AlertTriangle size={13} strokeWidth={2.2} /> : <Lock size={13} strokeWidth={2.2} />)}
          <span>{processing ? "Processing" : destructive ? "Check before you approve" : "Review before approving"}</span>
        </div>
        <span className="action-approval-card__tool-tag">{serviceName(action.toolName)}</span>
      </div>

      <h4 id={`action-title-${action.id}`} className="action-approval-card__title">
        {email ? "Send an email" : action.actionDescription}
      </h4>

      {!processing && destructive && action.riskReason && <p className="action-approval-card__risk">{action.riskReason}</p>}
      {action.previewNote && <p className="action-approval-card__note">{action.previewNote}</p>}

      {rows.length > 0 && (
        <div className="action-approval-card__payload-box">
          <Details action={action} />
        </div>
      )}

      {processing ? (
        <p className="action-approval-card__result-text" role="status">Processing your request…</p>
      ) : null}

      {error && (
        <div className="action-approval-card__error" role="alert">
          <AlertCircle size={14} />
          <span>{error}</span>
        </div>
      )}

      {status === "pending" && (
        <div className="action-approval-card__actions">
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={loading}
            onClick={handleApprove}
          >
            <Check size={14} />
            <span>{approveLabel(action)}</span>
          </button>
          <button
            type="button"
            className="btn btn--quiet btn--sm"
            disabled={loading}
            onClick={handleDiscard}
          >
            <X size={14} />
            <span>Discard</span>
          </button>
        </div>
      )}
    </div>
  );
}

export default ActionApprovalCard;
