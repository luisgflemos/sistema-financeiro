import { useWorkspacePane, useWorkspaceSignal } from "./workspace-tabs";
import { stableWorkspaceValue } from "./workspace-state";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Send, X, BookOpen } from "lucide-react";
import { api } from "./api";
import "./assistant.css";
import { FinReview, FinKnowledge, type FinProposal } from "./fin-actions";
import { openCashRule, ruleLabels } from "./cash-rule-editor";
import type { CashRule } from "./cash-rule-editor";

type HistoryStudy = {
  label: string;
  matched_records: number | null;
  matched_bank_movements?: number;
  first_date?: string | null;
  last_date?: string | null;
  error?: string;
  notices?: string[];
  filters?: Record<string, unknown>;
  groups?: { label: string; records: number; amount: string }[];
  omitted_records?: number;
  total_groups?: number;
};
type Message = {
  role: "user" | "assistant";
  content: string;
  evidence?: HistoryStudy[];
};
type CashFilters = {
  scenario?: string;
  start?: string;
  end?: string;
  as_of?: string;
  account_id?: string;
  cost_center_id?: string;
  category_id?: string;
  focus_key?: string;
  focus_category?: string;
  focus_subcategory?: string;
  focus_center?: string;
  focus_direction?: string;
};
type Context = { id?: string; label: string; cash_flow?: CashFilters };
type Position = { x: number; y: number };
const POSITION_KEY = "finare.fin-position";

function savedPosition(): Position | null {
  try {
    const value = JSON.parse(localStorage.getItem(POSITION_KEY) ?? "null");
    if (value && Number.isFinite(value.x) && Number.isFinite(value.y))
      return {
        x: Math.max(0, Math.min(1, value.x)),
        y: Math.max(0, Math.min(1, value.y)),
      };
  } catch {
    /* A posição é opcional se o navegador bloquear o armazenamento. */
  }
  return null;
}

function FinIcon() {
  return (
    <span className="brand-symbol fin-symbol" aria-hidden="true">
      <span />
      <span />
      <span />
      <span />
    </span>
  );
}

export function askAssistant(context?: Context) {
  window.dispatchEvent(
    new CustomEvent("finare:assistant", { detail: context }),
  );
}

export function Assistant({
  organizationId,
  screen,
  active = true,
}: {
  organizationId: string;
  screen: string;
  active?: boolean;
}) {
  const pane = useWorkspacePane();
  const activeRef = useRef(active);
  activeRef.current = active;
  const [open, setOpen] = useState(false);
  const [cashFilters, setCashFilters] = useState<CashFilters | null>(null);
  const cashRef = useRef(cashFilters);
  cashRef.current = cashFilters;
  const [actionProposal, setActionProposal] = useState<FinProposal | null>(
    null,
  );
  const [reviewProposal, setReviewProposal] = useState<FinProposal | null>(
    null,
  );
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [cashProposal, setCashProposal] = useState<CashRule | null>(null);
  useEffect(() => {
    const listener = (event: Event) => {
      const owner = (event as Event & { workspaceId?: string }).workspaceId;
      if (
        !activeRef.current ||
        (owner && owner !== pane?.id) ||
        stableWorkspaceValue(cashRef.current) ===
          stableWorkspaceValue((event as CustomEvent).detail)
      )
        return;
      setCashFilters((event as CustomEvent<CashFilters | null>).detail);
      setCashProposal(null);
      setActionProposal(null);
    };
    window.addEventListener("finare:cash-flow", listener);
    return () => window.removeEventListener("finare:cash-flow", listener);
  }, []);
  const [context, setContext] = useState<Context | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useWorkspaceSignal(
    !!question.trim() || !!actionProposal || !!cashProposal,
    busy,
  );
  const [host, setHost] = useState<Element>(document.body);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    controller.current?.abort();
    setBusy(false);
    setMessages([]);
    setQuestion("");
    setContext(null);
    setError("");
    setActionProposal(null);
    setReviewProposal(null);
    setKnowledgeOpen(false);
    setCashProposal(null);
  }, [organizationId]);
  const input = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<Position | null>(savedPosition);
  const [viewport, setViewport] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
    position: Position | null;
  } | null>(null);
  const suppressClick = useRef(false);
  function place(left: number, top: number, persist = false) {
    const rangeX = Math.max(0, window.innerWidth - 76),
      rangeY = Math.max(0, window.innerHeight - 80);
    const next = {
      x: rangeX ? Math.max(0, Math.min(1, (left - 8) / rangeX)) : 0,
      y: rangeY ? Math.max(0, Math.min(1, (top - 8) / rangeY)) : 0,
    };
    setPosition(next);
    if (drag.current) drag.current.position = next;
    if (persist) {
      try {
        localStorage.setItem(POSITION_KEY, JSON.stringify(next));
      } catch {
        /* Sem persistência, o botão continua móvel nesta sessão. */
      }
    }
  }
  useEffect(() => {
    const resize = () =>
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  useEffect(() => {
    function show(event: Event) {
      if (!activeRef.current) return;
      const next = (event as CustomEvent<Context | undefined>).detail;
      if (next) {
        // Uma mudança de movimento inicia outro contexto; não mistura conversas.
        controller.current?.abort();
        setBusy(false);
        setContext(next);
        setMessages([]);
        setError("");
        setQuestion("");
        setCashProposal(null);
        setActionProposal(null);
      }
      setOpen(true);
    }
    window.addEventListener("finare:assistant", show);
    const observer = new MutationObserver(() => {
      if (!activeRef.current) return;
      const dialogs = document.querySelectorAll("dialog[open]");
      const dialog = dialogs.item(dialogs.length - 1);
      setHost(
        dialog?.querySelector(".modal-header") ?? dialog ?? document.body,
      );
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["open"],
    });
    return () => {
      controller.current?.abort();
      observer.disconnect();
      window.removeEventListener("finare:assistant", show);
    };
  }, []);
  useEffect(() => {
    if (open && active) input.current?.focus();
  }, [open, host, active]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "nearest" });
  }, [messages, busy]);

  useEffect(() => {
    if (!active) return;
    const dialogs = document.querySelectorAll("dialog[open]");
    const dialog = dialogs.item(dialogs.length - 1);
    setHost(dialog?.querySelector(".modal-header") ?? dialog ?? document.body);
  }, [active]);
  async function send() {
    if (busy || !question.trim()) return;
    const text = question.trim();
    const next: Message[] = [...messages, { role: "user", content: text }];
    const request = new AbortController();
    controller.current = request;
    setMessages(next);
    setQuestion("");
    setBusy(true);
    setError("");
    setCashProposal(null);
    try {
      const recent = next.slice(-32);
      while (
        recent.length > 1 &&
        recent.reduce((total, item) => total + item.content.length, 0) > 32000
      )
        recent.shift();
      const response = await api<{
        answer: string;
        cash_proposal?: CashRule | null;
        action_proposal?: FinProposal | null;
        proposal_state?: "keep" | "replace" | "dismiss";
        history_evidence?: HistoryStudy[];
      }>("/organizations/" + organizationId + "/assistant/chat", {
        method: "POST",
        signal: request.signal,
        body: JSON.stringify({
          messages: recent.map(({ role, content }) => ({ role, content })),
          transaction_id: context?.id ?? null,
          screen: context?.cash_flow ? "Fluxo de Caixa" : screen,
          draft_context: actionProposal
            ? { kind: actionProposal.kind, payload: actionProposal.payload }
            : null,
          cash_flow:
            screen === "Fluxo de Caixa" || context?.cash_flow
              ? (context?.cash_flow ?? cashFilters ?? {})
              : null,
        }),
      });
      if (!request.signal.aborted) {
        setMessages([
          ...next,
          {
            role: "assistant",
            content: response.answer,
            evidence: response.history_evidence,
          },
        ]);
        setCashProposal(response.cash_proposal ?? null);
        if (response.action_proposal)
          setActionProposal(response.action_proposal);
        else if (response.proposal_state === "dismiss") setActionProposal(null);
      }
    } catch (problem) {
      if (!request.signal.aborted) {
        setError((problem as Error).message);
        setMessages(messages);
        setQuestion(text);
        setActionProposal(actionProposal);
        setCashProposal(cashProposal);
      }
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return (
    <>
      {createPortal(
        active && !open && (
          <button
            type="button"
            className={"assistant-launcher" + (dragging ? " is-dragging" : "")}
            title="Fin — arraste para mover; clique para conversar"
            style={
              position
                ? {
                    position: "fixed",
                    left: 8 + position.x * Math.max(0, viewport.width - 76),
                    top: 8 + position.y * Math.max(0, viewport.height - 80),
                    right: "auto",
                    bottom: "auto",
                  }
                : undefined
            }
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0) return;
              const rect = event.currentTarget.getBoundingClientRect();
              suppressClick.current = false;
              drag.current = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                left: rect.left,
                top: rect.top,
                moved: false,
                position,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const current = drag.current;
              if (!current || current.id !== event.pointerId) return;
              const dx = event.clientX - current.x,
                dy = event.clientY - current.y;
              if (!current.moved && Math.hypot(dx, dy) < 5) return;
              current.moved = true;
              setDragging(true);
              place(current.left + dx, current.top + dy);
            }}
            onPointerUp={(event) => {
              const current = drag.current;
              if (!current || current.id !== event.pointerId) return;
              suppressClick.current = current.moved;
              if (current.moved && current.position) {
                try {
                  localStorage.setItem(
                    POSITION_KEY,
                    JSON.stringify(current.position),
                  );
                } catch {
                  /* Opcional. */
                }
              }
              drag.current = null;
              setDragging(false);
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={() => {
              drag.current = null;
              setDragging(false);
              suppressClick.current = true;
            }}
            onKeyDown={(event) => {
              if (
                event.altKey &&
                ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(
                  event.key,
                )
              ) {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                place(
                  rect.left +
                    (event.key === "ArrowLeft"
                      ? -16
                      : event.key === "ArrowRight"
                        ? 16
                        : 0),
                  rect.top +
                    (event.key === "ArrowUp"
                      ? -16
                      : event.key === "ArrowDown"
                        ? 16
                        : 0),
                  true,
                );
              }
            }}
            onClick={(event) => {
              if (suppressClick.current && event.detail !== 0) {
                suppressClick.current = false;
                event.preventDefault();
                return;
              }
              suppressClick.current = false;
              setOpen(true);
            }}
            aria-label="Conversar com Assistente Finare"
            aria-describedby="fin-move-help"
          >
            <FinIcon /> <span className="fin-launcher-name">Fin</span>
            <span id="fin-move-help" className="sr-only">
              Arraste para reposicionar. Use Alt e as setas pelo teclado. Clique
              para conversar.
            </span>
          </button>
        ),
        host,
      )}
      {createPortal(
        active && open && (
          <aside
            className="assistant-panel"
            role="region"
            aria-label="Conversa com Assistente Finare"
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
              }
            }}
          >
            <header>
              <div>
                <FinIcon />
                <div>
                  <strong>Fin</strong>
                  <small>Assistente Finare · Converse enquanto trabalha</small>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Minimizar assistente"
              >
                <X size={20} />
              </button>
            </header>
            <div className="assistant-context">
              <button
                className="assistant-knowledge-button"
                type="button"
                onClick={() => {
                  setKnowledgeOpen(true);
                  setOpen(false);
                }}
                title="Ver e revisar os ensinamentos desta organização"
              >
                <BookOpen size={14} /> Ensinamentos
              </button>
              <span>
                {context?.cash_flow || screen === "Fluxo de Caixa"
                  ? "Sobre o Fluxo de Caixa"
                  : context
                    ? "Sobre este lançamento"
                    : "Orientação na Finare"}
              </span>
              <strong>{context?.label ?? screen}</strong>
              {context && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setContext(null);
                    setMessages([]);
                    setError("");
                    setCashProposal(null);
                    setActionProposal(null);
                  }}
                >
                  Voltar à conversa geral
                </button>
              )}
            </div>
            <div
              className="assistant-messages"
              role="log"
              aria-live="polite"
              aria-relevant="additions text"
            >
              {!messages.length && (
                <div className="assistant-welcome">
                  <strong>Como posso ajudar?</strong>
                  <p>
                    Posso analisar padrões, aprender orientações do negócio e
                    preparar lançamentos para sua revisão.
                  </p>
                  <div className="assistant-starters">
                    {(context?.cash_flow || screen === "Fluxo de Caixa"
                      ? [
                          "Explique as premissas desta projeção",
                          "Quais estimativas precisam de revisão?",
                        ]
                      : context
                        ? [
                            "Explique a sugestão deste lançamento",
                            "O que falta para identificar este movimento?",
                          ]
                        : [
                            "Como identificar os movimentos do extrato?",
                            "Como a Finare aprende com meu histórico?",
                          ]
                    ).map((text) => (
                      <button
                        type="button"
                        key={text}
                        onClick={() => {
                          setQuestion(text);
                          input.current?.focus();
                        }}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {messages.map((message, index) => (
                <div
                  className={
                    "assistant-message assistant-message-" + message.role
                  }
                  key={index}
                >
                  <small>{message.role === "user" ? "Você" : "Fin"}</small>
                  <p>{message.content}</p>
                  {message.evidence?.map((study, studyIndex) => (
                    <details className="assistant-evidence" key={studyIndex}>
                      <summary>
                        {study.error
                          ? "Consulta com limitação"
                          : `Histórico consultado · ${study.matched_records} registros`}
                      </summary>
                      <strong>{study.label}</strong>
                      {study.notices?.map((notice, i) => (
                        <p key={i}>{notice}</p>
                      ))}
                      {study.error ? (
                        <p>{study.error}</p>
                      ) : (
                        <>
                          <p>
                            {study.first_date?.split("-").reverse().join("/")} a{" "}
                            {study.last_date?.split("-").reverse().join("/")} ·{" "}
                            {study.matched_bank_movements} movimentos bancários.
                          </p>
                          <small>
                            {Object.entries(study.filters ?? {})
                              .filter(
                                ([, v]) =>
                                  v !== null &&
                                  v !== false &&
                                  (!Array.isArray(v) || v.length > 0),
                              )
                              .map(
                                ([k, v]) =>
                                  (({
                                    category: "Classificação",
                                    subcategory: "Subclassificação",
                                    party: "Cliente cadastrado",
                                    cost_center: "Centro de Custos",
                                    account: "Conta",
                                    description_any: "Descrição contém",
                                    description_none: "Descrição exclui",
                                    direction: "Natureza",
                                    from_on: "De",
                                    until_on: "Até",
                                    day_min: "Do dia",
                                    day_max: "Até o dia",
                                    amount_min: "Valor mínimo",
                                    amount_max: "Valor máximo",
                                  })[k] ?? k) +
                                  ": " +
                                  (Array.isArray(v)
                                    ? v.join(", ")
                                    : v === "CREDIT"
                                      ? "Receita"
                                      : v === "DEBIT"
                                        ? "Despesa"
                                        : String(v)),
                              )
                              .join(" · ")}
                          </small>
                          {study.groups && study.groups.length > 0 && (
                            <div className="assistant-evidence-table">
                              <table>
                                <thead>
                                  <tr>
                                    <th>Padrão observado</th>
                                    <th>Registros</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {study.groups.map((g, i) => (
                                    <tr key={i}>
                                      <td>{g.label}</td>
                                      <td>{g.records}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                          {Boolean(study.omitted_records) && (
                            <small>
                              Há {study.omitted_records} registros em outros
                              grupos. Exibindo os 20 grupos mais frequentes.
                            </small>
                          )}
                          <small>
                            Contagens calculadas em toda a base confirmada do
                            escopo. Não são uma amostra nem uma aprovação
                            automática.
                          </small>
                        </>
                      )}
                    </details>
                  ))}
                </div>
              ))}
              {busy && (
                <p role="status" className="assistant-thinking">
                  Consultando o histórico e preparando a resposta…
                </p>
              )}
              {actionProposal && (
                <div className="cash-chat-proposal">
                  <strong>
                    {actionProposal.kind !== "CREATE_ENTRIES"
                      ? "Ensinamento para confirmação"
                      : "Lançamentos para confirmação"}
                  </strong>
                  <p>
                    Nada foi gravado. Revise os detalhes antes de confirmar.
                  </p>
                  <button
                    className="primary"
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setReviewProposal(actionProposal);
                      setOpen(false);
                    }}
                  >
                    {actionProposal.title}
                  </button>
                </div>
              )}
              {cashProposal && (
                <div className="cash-chat-proposal">
                  <strong>Proposta para Revisão</strong>
                  <p>
                    {ruleLabels[cashProposal.operation]} ·{" "}
                    {cashProposal.keys.length} grupo(s)
                  </p>
                  <p>
                    {cashProposal.from_on.split("-").reverse().join("/")} a{" "}
                    {cashProposal.until_on.split("-").reverse().join("/")}
                  </p>
                  <small>
                    Nenhuma alteração foi aplicada. Confira o impacto e
                    confirme.
                  </small>
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      setOpen(false);
                      openCashRule(cashProposal.keys, cashProposal);
                      setCashProposal(null);
                      setActionProposal(null);
                    }}
                  >
                    Revisar Impacto da Proposta
                  </button>
                </div>
              )}
              <div ref={bottom} />
            </div>
            {error && (
              <p className="assistant-error" role="alert">
                {error}
              </p>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void send();
              }}
            >
              <label htmlFor="assistant-question">Sua mensagem</label>
              <textarea
                id="assistant-question"
                ref={input}
                value={question}
                maxLength={3000}
                rows={2}
                placeholder="Converse com a Fin…"
                onChange={(event) => setQuestion(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    !event.shiftKey &&
                    !event.nativeEvent.isComposing
                  ) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              <div>
                <button
                  type="button"
                  disabled={busy || !messages.length}
                  onClick={() => {
                    setMessages([]);
                    setError("");
                    setQuestion("");
                    setCashProposal(null);
                    setActionProposal(null);
                  }}
                >
                  Nova conversa
                </button>
                <button
                  type="submit"
                  className="primary"
                  disabled={busy || !question.trim()}
                >
                  <Send size={16} /> Enviar
                </button>
              </div>
              <small>
                Sugestões precisam de revisão. Ensinamentos e comandos só são
                gravados após sua confirmação na prévia.
              </small>
            </form>
          </aside>
        ),
        host.closest("dialog") ?? document.body,
      )}
      {reviewProposal && (
        <FinReview
          organizationId={organizationId}
          proposal={reviewProposal}
          onClose={() => {
            setReviewProposal(null);
            setOpen(true);
          }}
          onAdjust={() => {
            setReviewProposal(null);
            setOpen(true);
            setQuestion("Quero ajustar a proposta: ");
            input.current?.focus();
          }}
          onDone={(message) => {
            setMessages((old) => [
              ...old,
              { role: "assistant", content: message },
            ]);
            setActionProposal(null);
            setReviewProposal(null);
            setOpen(true);
          }}
        />
      )}
      {knowledgeOpen && (
        <FinKnowledge
          organizationId={organizationId}
          onClose={() => {
            setKnowledgeOpen(false);
            setOpen(true);
          }}
          onTeach={() => {
            setKnowledgeOpen(false);
            setOpen(true);
            setQuestion("Quero ensinar ao Fin: ");
            input.current?.focus();
          }}
          onRevise={(title) => {
            setKnowledgeOpen(false);
            setOpen(true);
            setQuestion('Quero revisar o ensinamento "' + title + '": ');
            input.current?.focus();
          }}
        />
      )}
    </>
  );
}
