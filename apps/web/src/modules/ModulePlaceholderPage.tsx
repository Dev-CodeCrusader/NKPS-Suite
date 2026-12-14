import { formatRoleName } from '@nkps/shared';
import { useAuth } from '../lib/authContext';

export function ModulePlaceholderPage({
  title,
  milestone,
  description,
}: {
  title: string;
  milestone: string;
  description: string;
}) {
  const { activeBranch, primaryRoleLabel } = useAuth();

  return (
    <div className="mx-auto max-w-3xl rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
        <span className="rounded-full bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700">
          Scheduled for {milestone}
        </span>
      </div>
      <p className="mt-3 text-sm leading-relaxed text-slate-600">{description}</p>
      <div className="mt-4 rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
        Active branch: <span className="font-medium text-slate-800">{activeBranch?.name ?? 'All branches'}</span> · Role:{' '}
        <span className="font-medium text-slate-800">{formatRoleName(primaryRoleLabel)}</span>
      </div>
    </div>
  );
}
