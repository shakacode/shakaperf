/*
 * Copyright (c) 2026 ShakaCode LLC.
 *
 * This file is part of ShakaPerf. Use is governed by The ShakaPerf
 * License in LICENSE.md.
 */

import type { RunnerResult } from 'lighthouse';

import type { Marker, PhaseSample } from './lighthouse-config';
import { SHAKA_PERF_ANNOTATION_PREFIX } from './timeline-comparison';

function extractPerformanceMarkerTime(
  result: RunnerResult,
  markerName: string
): number | null {
  const traceEvents = result.artifacts.Trace.traceEvents;
  const event = traceEvents.find((event: any) => event.name === markerName);
  if (!event) {
    return null;
  }
  return event.args.data!.startTime!;
}

function extractPerformanceDuration(
  result: RunnerResult,
  startMarker: string,
  endMarker: string
): number | null {
  const startTime = extractPerformanceMarkerTime(result, startMarker);
  const endTime = extractPerformanceMarkerTime(result, endMarker);
  if (startTime === null || endTime === null) {
    return null;
  }
  return endTime - startTime;
}

/**
 * Returns the raw trace event `ts` (microseconds, monotonic clock) for a given
 * performance mark name. This is in the same clock domain as devtools log timestamps
 * (which are in seconds). Convert: ts / 1_000_000 = seconds.
 */
export function extractRawTraceTimestamp(
  result: RunnerResult,
  markerName: string
): number | null {
  const traceEvents = result.artifacts.Trace.traceEvents;
  const event = traceEvents.find((event: any) => event.name === markerName);
  if (!event) {
    return null;
  }
  return (event as any).ts ?? null;
}

/**
 * Returns the raw trace `ts` (microseconds, monotonic clock — same domain as
 * devtools-log seconds, i.e. `ts / 1_000_000`) of the page's Largest Contentful
 * Paint: the LAST `largestContentfulPaint::Candidate` trace event, since LCP is
 * the final candidate. Returns null if the page emitted no LCP candidate. Used
 * as the cutoff for the "before LCP" network metrics.
 */
export function extractLcpRawTraceTimestamp(
  result: RunnerResult
): number | null {
  const traceEvents = result.artifacts.Trace.traceEvents;
  let lcpTs: number | null = null;
  for (const event of traceEvents) {
    if ((event as any).name === 'largestContentfulPaint::Candidate' && (event as any).ts != null) {
      lcpTs = (event as any).ts;
    }
  }
  return lcpTs;
}

export function extractMarkers(
  result: RunnerResult,
  markers: Marker[],
  prefix: string
): PhaseSample[] {
  const results: PhaseSample[] = [];

  for (const marker of markers) {
    if (marker.start) {
      const duration = extractPerformanceDuration(result, marker.start, marker.end);
      if (duration != null) {
        results.push({
          phase: prefix + marker.label,
          duration: duration * 1000,
          sign: 1,
          start: 0,
          unit: 'ms'
        });
      }
    } else {
      const time = extractPerformanceMarkerTime(result, marker.end);
      if (time != null) {
        results.push({
          phase: prefix + marker.label,
          duration: time * 1000,
          sign: 1,
          start: 0,
          unit: 'ms'
        });
      }
    }
  }

  return results;
}

/**
 * One ms phase per name: the summed duration of every `performance.measure`
 * with that name. Chrome traces a measure as a 'b'/'e' pair sharing name and
 * async id, or as one 'X' event with `dur`.
 */
export function extractUserTimingMeasures(result: RunnerResult, names: string[]): PhaseSample[] {
  if (names.length === 0) return [];
  const wanted = new Set(names);
  const totalsUs = new Map<string, number>(names.map((name) => [name, 0]));
  const openBegins = new Map<string, number[]>();
  for (const event of result.artifacts.Trace.traceEvents as any[]) {
    if (!wanted.has(event.name) || !event.cat?.includes('blink.user_timing')) continue;
    const key = `${event.name}\u0000${event.id ?? event.id2?.local ?? event.id2?.global ?? ''}`;
    if (event.ph === 'b') {
      const open = openBegins.get(key);
      if (open) open.push(event.ts); else openBegins.set(key, [event.ts]);
    } else if (event.ph === 'e') {
      const beginTs = openBegins.get(key)?.pop();
      if (beginTs != null) totalsUs.set(event.name, totalsUs.get(event.name)! + event.ts - beginTs);
    } else if (event.ph === 'X' && event.dur) {
      totalsUs.set(event.name, totalsUs.get(event.name)! + event.dur);
    }
  }
  return names.map((name) => ({ phase: name, duration: totalsUs.get(name)!, sign: 1, start: 0, unit: 'ms' }));
}

export interface TestAnnotationMark {
  label: string;
  /** Raw trace `ts` in microseconds (devtools-log clock). */
  timestampUs: number;
}

/** The `annotate(label)` marks of a run, in trace order. */
export function extractTestAnnotationMarks(result: RunnerResult): TestAnnotationMark[] {
  const marks: TestAnnotationMark[] = [];
  for (const event of result.artifacts.Trace.traceEvents as any[]) {
    if (typeof event.name !== 'string' || !event.name.startsWith(SHAKA_PERF_ANNOTATION_PREFIX)) continue;
    if (!event.cat?.includes('blink.user_timing') || event.ts == null) continue;
    marks.push({ label: event.name.slice(SHAKA_PERF_ANNOTATION_PREFIX.length), timestampUs: event.ts });
  }
  return marks;
}
