// The machine passport: everything about the machine and browser that a
// reader needs to judge or reproduce a result set. Each probe that cannot run
// on this platform reports "unknown" instead of failing.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { arch, cpus, freemem, loadavg, platform, release, totalmem, type as osType } from 'node:os';
import type { Browser } from 'playwright-core';
import type { GpuDescription } from '../harness/passport.ts';
import { CHROME_ARGS, openBenchPage } from './browser.ts';

export interface PowerState {
  source: 'ac' | 'battery' | 'unknown';
  lowPowerMode: boolean | 'unknown';
  detail: string;
}

export interface Passport {
  collectedAt: string;
  cpu: { model: string; cores: number; arch: string };
  memory: { totalBytes: number; freeBytes: number };
  os: { platform: string; name: string; version: string; kernel: string };
  node: string;
  browser: { name: string; version: string; headless: boolean; args: string[] };
  page: GpuDescription;
  power: PowerState;
  loadAverage: number[];
}

function run(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  } catch {
    return null;
  }
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
}

function describeOs(): Passport['os'] {
  const kernel = `${osType()} ${release()}`;
  if (platform() === 'darwin') {
    const name = run('sw_vers', ['-productName']) ?? 'macOS';
    const version = run('sw_vers', ['-productVersion']) ?? 'unknown';
    return { platform: 'darwin', name, version, kernel };
  }
  if (platform() === 'linux') {
    const release = readText('/etc/os-release') ?? '';
    const field = (key: string) => release.match(new RegExp(`^${key}="?([^"\\n]*)"?`, 'm'))?.[1];
    return { platform: 'linux', name: field('NAME') ?? 'Linux', version: field('VERSION_ID') ?? 'unknown', kernel };
  }
  return { platform: platform(), name: osType(), version: release(), kernel };
}

function macPower(): PowerState {
  const battery = run('pmset', ['-g', 'batt']);
  const settings = run('pmset', ['-g']);
  let source: PowerState['source'] = 'unknown';
  if (battery?.includes("'AC Power'")) source = 'ac';
  else if (battery?.includes("'Battery Power'")) source = 'battery';
  // Older macOS reports "lowpowermode 0|1"; newer reports "powermode 0|1|2",
  // where 1 is Low Power Mode (0 automatic, 2 high power).
  const lowPower = settings?.match(/^\s*(?:lowpowermode|powermode)\s+(\d)/m);
  return {
    source,
    lowPowerMode: lowPower ? lowPower[1] === '1' : 'unknown',
    detail: [battery?.split('\n')[0], lowPower?.[0]?.trim()].filter(Boolean).join('; ') || 'pmset unavailable',
  };
}

function linuxPower(): PowerState {
  const base = '/sys/class/power_supply';
  let source: PowerState['source'] = 'unknown';
  const details: string[] = [];
  if (existsSync(base)) {
    for (const supply of readdirSync(base)) {
      const type = readText(`${base}/${supply}/type`);
      const online = readText(`${base}/${supply}/online`);
      details.push(`${supply}: type=${type} online=${online}`);
      if (type === 'Mains' && online === '1') source = 'ac';
      if (type === 'Mains' && online === '0' && source === 'unknown') source = 'battery';
    }
  }
  const profile = readText('/sys/firmware/acpi/platform_profile');
  if (profile) details.push(`platform_profile=${profile}`);
  return {
    source,
    lowPowerMode: profile ? profile === 'low-power' : 'unknown',
    detail: details.join('; ') || 'no /sys/class/power_supply entries',
  };
}

export function describePower(): PowerState {
  if (platform() === 'darwin') return macPower();
  if (platform() === 'linux') return linuxPower();
  return { source: 'unknown', lowPowerMode: 'unknown', detail: `no power probe for ${platform()}` };
}

/** Collects the passport. Opens one extra page (never a measured one) to ask the browser about its GPU. */
export async function collectPassport(browser: Browser, baseUrl: string, headed: boolean): Promise<Passport> {
  const { context, page } = await openBenchPage(browser, baseUrl);
  let description: GpuDescription;
  try {
    description = await page.evaluate(() => globalThis.bench.describeGpu());
  } finally {
    await context.close();
  }
  const processor = cpus();
  return {
    collectedAt: new Date().toISOString(),
    cpu: { model: processor[0]?.model.trim() ?? 'unknown', cores: processor.length, arch: arch() },
    memory: { totalBytes: totalmem(), freeBytes: freemem() },
    os: describeOs(),
    node: process.version,
    browser: { name: 'Google Chrome', version: browser.version(), headless: !headed, args: CHROME_ARGS },
    page: description,
    power: describePower(),
    loadAverage: loadavg(),
  };
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/\(r\)|\(tm\)|cpu|@.*$/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** A folder name for this machine, e.g. "apple-m4-max-16c-128gb-macos-26". */
export function machineSlug(passport: Pick<Passport, 'cpu' | 'memory' | 'os'>): string {
  const memoryGb = Math.round(passport.memory.totalBytes / 2 ** 30);
  const osMajor = passport.os.version.split('.')[0];
  return [slug(passport.cpu.model), `${passport.cpu.cores}c`, `${memoryGb}gb`, slug(passport.os.name), osMajor].join('-');
}
