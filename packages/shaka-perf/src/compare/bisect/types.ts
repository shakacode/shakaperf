/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

export type BisectCategory = 'visreg' | 'perf' | 'accessibility';

type CompareCategory = 'visreg' | 'perf';

/** The `--categories` name that measures each kind of regression. */
export const COMPARE_CATEGORY_FOR_BISECT = {
  visreg: 'visreg',
  perf: 'perf',
  accessibility: 'visreg',
} as const satisfies Record<BisectCategory, CompareCategory>;

export function compareCategoriesForBisect(categories: Iterable<BisectCategory>): CompareCategory[] {
  return [...new Set([...categories].map((category) => COMPARE_CATEGORY_FOR_BISECT[category]))];
}

export type BisectRepairKind = 'test-harness' | 'build' | 'data' | 'other';

export interface BisectRepairCommand {
  description: string;
  command: string;
}

export interface BisectRepair {
  id: string;
  kind: BisectRepairKind;
  purpose: string;
  filename: string;
  sha256: string;
  order: number;
  appliesToAll: boolean;
  applicableShas: string[];
  prepareCommands: BisectRepairCommand[];
  cleanupCommands: BisectRepairCommand[];
  registeredAt: string;
  source: 'config';
}

export type BisectRepairStepStatus = 'not-run' | 'succeeded' | 'failed';

export interface BisectRepairApplicationEvidence {
  repairId: string;
  apply: BisectRepairStepStatus;
  prepare: BisectRepairStepStatus;
  cleanup: BisectRepairStepStatus;
  reverse: BisectRepairStepStatus;
  errors: string[];
}

export interface BisectRepairEvidence {
  evaluationId: string;
  sha: string;
  repairIds: string[];
  repairSetFingerprint: string;
  applications: BisectRepairApplicationEvidence[];
}

export type TargetStatus = 'active' | 'found' | 'invalid';

export interface BisectTestSelection {
  testFile: string;
  testName: string;
}

export interface TargetKey {
  id: string;
  category: BisectCategory;
  testFile: string;
  testName: string;
  viewport: string;
  subject: string;
}

export interface TargetEvaluationAtCommit {
  targetId: string;
  commitSha: string;
  regressionDetected: boolean;
  evidence: Record<string, string | number | boolean | null>;
  evidenceArtifacts: string[];
}

export interface BisectTarget extends TargetKey {
  status: TargetStatus;
  firstBadSha?: string;
  invalidReason?: string;
  recordedTargetEvaluations: Record<string, TargetEvaluationAtCommit>;
}

export interface NativeBisectDecision {
  sha: string;
  verdict: 'good' | 'bad';
}

export interface BisectTargetGroup {
  id: string;
  status: 'pending' | 'running' | 'complete';
  goodSha: string;
  badSha: string;
  targetIds: string[];
  decisions: NativeBisectDecision[];
  firstBadSha?: string;
  previewCandidateSha?: string;
}

export interface CommitRun {
  sha: string;
  compareCompleted: boolean;
  requestedCategories: BisectCategory[];
  requestedTests: BisectTestSelection[];
  experimentReloadMode: 'commands' | 'container';
  usedFallback: boolean;
  repairIds: string[];
  repairSetFingerprint: string;
  repairEvidence: BisectRepairEvidence;
  compareResultsPath?: string;
  startedAt: string;
  finishedAt?: string;
  infrastructureError?: string;
  reusedResults?: boolean;
}

interface BisectNextActionBase {
  sha: string;
  categories: BisectCategory[];
  tests: BisectTestSelection[];
  targetIds: string[];
}

export type BisectNextAction = BisectNextActionBase & (
  | { kind: 'validate-good-ref' }
  | { kind: 'measure-candidate' }
);

export interface BisectSession {
  status: 'running' | 'complete' | 'interrupted' | 'failed';
  mode: 'primary' | 'merge-investigation' | 'complete';
  identity: BisectRepositoryIdentity;
  compatibility: BisectCompatibility;
  originalExperiment: { sha: string; branch: string | null };
  control: { sha: string; branch: string | null };
  rebuildStrategy: PersistedRebuildStrategy;
  repairs: BisectRepair[];
  repairApplications: BisectRepairEvidence[];
  reportInput: { filename: string; sha256: string };
  primary: BisectSearchPhase;
  mergeQueue: string[];
  mergeInvestigations: Record<string, MergeInvestigation>;
  commitRuns: Record<string, CommitRun>;
  startedAt: string;
  finishedAt?: string;
  failure?: string;
}

export type PersistedAttemptStatus = 'running' | 'complete' | 'incomplete';

export interface CommitAttempt {
  id: string;
  sha: string;
  status: PersistedAttemptStatus;
  requestedCategories: BisectCategory[];
  requestedTests: BisectTestSelection[];
  experimentReloadMode: 'commands' | 'container';
  usedFallback: boolean;
  repairIds: string[];
  repairSetFingerprint: string;
  repairEvidence?: BisectRepairEvidence;
  startedAt: string;
  finishedAt?: string;
  compareResultsPath?: string;
  error?: string;
}

export interface BisectSearchPhase {
  id: string;
  status: 'pending' | 'running' | 'complete' | 'failed';
  goodSha: string;
  badSha: string;
  orderedCommits: string[];
  commitSubjects: Record<string, string>;
  commitParents: Record<string, string[]>;
  targets: BisectTarget[];
  groups: BisectTargetGroup[];
  activeGroupId?: string;
  attempts: CommitAttempt[];
  startedAt?: string;
  finishedAt?: string;
}

export interface BisectRepositoryIdentity {
  controlRoot: string;
  experimentRoot: string;
  controlGitCommonDir: string;
  experimentGitCommonDir: string;
  controlOrigin: string | null;
  experimentOrigin: string | null;
}

export interface PersistedRebuildStrategy {
  mode: 'commands' | 'container';
  commands: string[];
}

export interface BisectCompatibility {
  configFingerprint: string;
  categoriesFingerprint: string;
  testsFingerprint: string;
  rebuildFingerprint: string;
  repairsFingerprint: string;
  rangeFingerprint: string;
  effective: {
    config: unknown;
    categories: BisectCategory[];
    tests: BisectTestSelection[];
    rebuildStrategy: PersistedRebuildStrategy;
    repairs: BisectRepair[];
    range: { goodSha: string; badSha: string };
  };
}

export type MergeTargetResult =
  | { kind: 'merge-uninvestigated' }
  | { kind: 'merge-introduced' }
  | { kind: 'source-found'; sourceSha: string }
  | { kind: 'nested-merge'; sourceSha: string }
  | { kind: 'octopus-unsupported' };

export interface MergeInvestigation {
  mergeSha: string;
  parents: string[];
  status: 'merge-uninvestigated' | 'running' | 'complete' | 'octopus-unsupported' | 'failed';
  targetIds: string[];
  phase?: BisectSearchPhase;
  targetResults: Record<string, MergeTargetResult>;
  failure?: string;
}
