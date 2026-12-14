import { useEffect, useState } from 'react';
import { Bell, CheckCheck, Send } from 'lucide-react';
import { ALL_BRANCHES_ID } from '@nkps/shared';
import { useAuth } from '../lib/authContext';
import { coreDb, requireSupabase } from '../lib/supabase';
import type { NotificationRecord } from '../lib/types';

export function NotificationBell() {
  const { staff, activeBranchId, activeBranch } = useAuth();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<NotificationRecord[]>([]);
  const [sendingTest, setSendingTest] = useState(false);

  const timezone = activeBranch?.timezone ?? 'Asia/Kolkata';

  useEffect(() => {
    if (!staff) return;
    let active = true;

    const load = async () => {
      const { data } = await coreDb()
        .from('notifications')
        .select('*')
        .eq('recipient_staff_id', staff.id)
        .is('deleted_at', null)
        .order('created_at', { ascending: false })
        .limit(20);
      if (active && data) {
        setItems(data as NotificationRecord[]);
      }
    };
    void load();

    const client = requireSupabase();
    const channel = client
      .channel(`notifications:${staff.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'core',
          table: 'notifications',
          filter: `recipient_staff_id=eq.${staff.id}`,
        },
        (payload) => {
          if (payload.eventType === 'INSERT') {
            const next = payload.new as NotificationRecord;
            setItems((prev) => [next, ...prev.filter((i) => i.id !== next.id)].slice(0, 20));
          } else if (payload.eventType === 'UPDATE') {
            const updated = payload.new as NotificationRecord;
            setItems((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
          }
        },
      )
      .subscribe();

    return () => {
      active = false;
      void client.removeChannel(channel);
    };
  }, [staff]);

  const unreadCount = items.filter((n) => !n.read_at).length;

  const markRead = async (id: string) => {
    const now = new Date().toISOString();
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, read_at: now } : n)));
    await coreDb().from('notifications').update({ read_at: now }).eq('id', id);
  };

  const markAllRead = async () => {
    if (!staff || unreadCount === 0) return;
    const now = new Date().toISOString();
    setItems((prev) => prev.map((n) => (n.read_at ? n : { ...n, read_at: now })));
    await coreDb()
      .from('notifications')
      .update({ read_at: now })
      .eq('recipient_staff_id', staff.id)
      .is('read_at', null);
  };

  const sendTestNotification = async () => {
    if (!staff) return;
    setSendingTest(true);
    try {
      const branchId = activeBranchId && activeBranchId !== ALL_BRANCHES_ID ? activeBranchId : null;
      await coreDb().from('notifications').insert({
        recipient_staff_id: staff.id,
        branch_id: branchId,
        title: 'Realtime notification check',
        body: `Delivered to ${staff.full_name} via Supabase Realtime.`,
        channel: 'in_app',
      });
    } finally {
      setSendingTest(false);
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label="Notifications"
        className="relative rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
      >
        <Bell className="h-5 w-5" />
        {unreadCount > 0 && (
          <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed inset-x-3 top-16 z-50 rounded-xl border border-slate-200 bg-white shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <span className="text-sm font-semibold text-slate-900">Notifications</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void sendTestNotification()}
                disabled={sendingTest}
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-indigo-700 hover:bg-indigo-50 disabled:opacity-50"
                title="Send real-time test notification"
              >
                <Send className="h-3 w-3" />
                Test
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void markAllRead()}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  Read all
                </button>
              )}
            </div>
          </div>

          <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
            {items.length === 0 ? (
              <p className="px-4 py-6 text-center text-xs text-slate-500">
                No notifications yet.
              </p>
            ) : (
              items.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => void markRead(n.id)}
                  className={`block w-full px-4 py-3 text-left transition hover:bg-slate-50 ${
                    n.read_at ? 'opacity-70' : 'bg-indigo-50/40'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs font-semibold text-slate-900">{n.title}</p>
                    {!n.read_at && (
                      <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-indigo-600" />
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-600">{n.body}</p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {new Date(n.created_at).toLocaleString('en-IN', {
                      timeZone: timezone,
                      dateStyle: 'short',
                      timeStyle: 'short',
                    })}
                  </p>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
