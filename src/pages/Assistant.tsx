import React, { useEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { assistant as assistantApi, AssistantQuota } from '../lib/api';
import { useQuery } from '../lib/hooks';
import PlanLock from '../components/PlanLock';
import { Loading } from '../components/DataStates';
import MiniMarkdown from '../lib/miniMarkdown';
import './Assistant.scss';

const IDEAS = [
  "What's low on stock?",
  'How is my profit this month compared to last month?',
  'Who owes me the most?',
  'What should I reorder?',
];

interface ChatMessage { role: 'user' | 'assistant'; text: string; }

// The model never touches the database — every fact it states comes from
// a tool call the assistant Edge Function makes as THIS user's own login,
// so a role's normal restrictions (what they can see, which branch) apply
// exactly as they would anywhere else in the app (migration 0036, Phase 7b).
export default function Assistant() {
  const { data: quota, loading: quotaLoading, refetch: refetchQuota } = useQuery<AssistantQuota>(() => assistantApi.quota(), []);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [input, setInput] = useState('');
  const [asking, setAsking] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, asking]);

  const outOfQuestions = (quota?.remaining ?? 1) <= 0;

  const ask = async (question: string) => {
    const q = question.trim();
    if (!q || asking || outOfQuestions) return;
    setMessages(m => [...m, { role: 'user', text: q }]);
    setInput('');
    setAsking(true);
    try {
      const res = await assistantApi.ask(q, history);
      setMessages(m => [...m, { role: 'assistant', text: res.answer ?? "I couldn't find an answer to that." }]);
      setHistory(res.messages ?? []);
      refetchQuota();
    } catch (err: any) {
      setMessages(m => [...m, { role: 'assistant', text: err.message ?? 'Something went wrong. Try again.' }]);
    } finally {
      setAsking(false);
    }
  };

  if (quotaLoading) return <Loading label="Loading Ask ProfixBook…" />;

  if (quota && !quota.enabled) {
    return (
      <div>
        <div className="page-header"><div className="page-title"><h1>Ask ProfixBook</h1><p>Plain answers from your own records</p></div></div>
        <PlanLock feature="assistant" title="Ask your business a question" preview="chat"
          points={['Answers from your real sales, stock and profit', 'Ask what to reorder, what sells, who owes you', '20 questions a month on Growth, 100 on Business']}>
          <p>Type a question the way you would ask your manager.</p>
        </PlanLock>
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-title">
          <h1>Ask ProfixBook</h1>
          <p>{quota ? `${quota.remaining} of ${quota.limit} questions left this month${outOfQuestions && quota.limit < 100 ? '. Business includes 100.' : ''}` : ' '}</p>
        </div>
      </div>

      {/* Height-capped card, not sized off the viewport: other things (the
          read-only banner) can render above it and push the box out of reach. */}
      <div className="card ask-card">
        <div className="ask-scroll">
          {messages.length === 0 && (
            <div className="ask-start">
              <h2>What do you want to know?</h2>
              <p>Answers come from your own sales, stock and money records.</p>
              <div className="ask-ideas">
                {IDEAS.map(q => <button key={q} type="button" onClick={() => ask(q)} disabled={asking || outOfQuestions}>{q}</button>)}
              </div>
            </div>
          )}
          {/* Answers come back as Markdown (bold, lists, tables); rendering
              them is what stops customers seeing literal ** and | pipes. */}
          {messages.map((m, i) => m.role === 'user' ? (
            <div key={i} className="ask-msg is-user">{m.text}</div>
          ) : (
            <MiniMarkdown key={i} text={m.text} className="ask-msg is-answer" />
          ))}
          {asking && <div className="ask-wait" role="status">Looking through your records…</div>}
          <div ref={bottomRef} />
        </div>

        <form onSubmit={e => { e.preventDefault(); ask(input); }} className="ask-form">
          <div className="dt-search">
            <input
              value={input}
              onChange={e => setInput(e.target.value)}
              aria-label="Your question"
              placeholder={outOfQuestions ? 'No questions left this month' : 'Ask about your sales, stock or profit…'}
              disabled={asking || outOfQuestions}
              autoFocus
            />
          </div>
          <button className="btn-primary" type="submit" aria-label="Ask" title="Ask" disabled={asking || outOfQuestions || !input.trim()}>
            <Send size={15} />
          </button>
        </form>
      </div>
    </div>
  );
}
