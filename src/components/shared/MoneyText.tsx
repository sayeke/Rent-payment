import type { ReactElement } from 'react';
import { clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { formatRm, formatSignedRm } from '../../../shared/money';
import type { Sen } from '../../../shared/types';

export interface MoneyTextProps {
  sen: Sen;
  signed?: boolean;
  mutedPrefix?: boolean;
  className?: string;
}

export function MoneyText({
  sen,
  signed = false,
  mutedPrefix = false,
  className,
}: MoneyTextProps): ReactElement {
  const safeSen = Number.isFinite(sen) ? Math.round(sen) : 0;
  const baseClass = twMerge(clsx('tabular-nums whitespace-nowrap', className));

  if (!mutedPrefix) {
    const formatted = signed ? formatSignedRm(safeSen) : formatRm(safeSen);
    return <span className={baseClass}>{formatted}</span>;
  }

  const normalized = Object.is(safeSen, -0) ? 0 : safeSen;
  const signPrefix = normalized < 0 ? '-' : signed && normalized > 0 ? '+' : '';
  const unsignedAmount = formatRm(Math.abs(normalized), { showCurrency: false });

  return (
    <span className={baseClass}>
      <span className="mr-1 font-medium opacity-55">{signPrefix}RM</span>
      <span>{unsignedAmount}</span>
    </span>
  );
}
