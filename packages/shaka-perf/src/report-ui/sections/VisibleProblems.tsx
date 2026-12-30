/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import { createContext, useContext, type ReactNode } from 'react';
import type { BisectCategory } from '../../compare/bisect/types';

const VisibleProblemsContext = createContext<ReadonlySet<BisectCategory> | null>(null);

/** The kinds of problems the selected bisect commit caused; null shows every kind. */
export const VisibleProblemsProvider = VisibleProblemsContext.Provider;

/** A part of a stage's section that shows one kind of problem. */
export function ProblemSection({ category, children }: { category: BisectCategory; children?: ReactNode }) {
  const visible = useContext(VisibleProblemsContext);
  return visible === null || visible.has(category) ? <>{children}</> : null;
}
