'use client';

import { useFormStatus } from 'react-dom';

export function RunButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending}>
      {pending ? 'Ranking… (up to a minute)' : label}
    </button>
  );
}
