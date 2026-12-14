'use client';

// Terminál na tabletu: React přípojka na lib/terminalStore (jedna instance na stránku).
import { useEffect, useSyncExternalStore } from 'react';
import { terminalStore } from '@/lib/terminalStore';
import { useKioskShift } from '../KioskShiftGate';

/** Stav Terminálu a jednající člověk (kdo u tabletu stojí; operace jdou pod jeho jménem). */
export function useTerminal() {
  const snap = useSyncExternalStore(terminalStore.subscribe, terminalStore.getSnapshot, terminalStore.getServerSnapshot);
  const { active } = useKioskShift();
  const by = active?.id ?? null;
  useEffect(() => terminalStore.start(), []);
  useEffect(() => { terminalStore.nastavJednajiciho(by); }, [by]);
  return { snap, by, store: terminalStore };
}

/** Jen přehled pro hlavičku tabletu (jestli záložka má být vidět); načítá jen s oprávněním. */
export function useTerminalStav(povoleno: boolean) {
  const snap = useSyncExternalStore(terminalStore.subscribe, terminalStore.getSnapshot, terminalStore.getServerSnapshot);
  useEffect(() => (povoleno ? terminalStore.start() : undefined), [povoleno]);
  return snap;
}
