/** Calendar artifacts for a locked plan: an .ics invite and a Google Calendar template link. */
import { createEvent } from "ics";
import type { Slot } from "./types";

export interface CalendarEventInput {
  uid: string;
  title: string;
  start: string; // UTC ISO
  end: string; // UTC ISO
  description?: string;
}

/** Returns the .ics text (times in UTC, so every calendar app shows the right local time). */
export function buildIcs(e: CalendarEventInput): string {
  const { error, value } = createEvent({
    uid: e.uid,
    productId: "slotbot/ics",
    title: e.title,
    description: e.description ?? "Planned with LetsMeet",
    start: Date.parse(e.start),
    startInputType: "utc",
    startOutputType: "utc",
    end: Date.parse(e.end),
    endInputType: "utc",
    endOutputType: "utc",
    status: "CONFIRMED",
    busyStatus: "BUSY",
    alarms: [{ action: "display", description: e.title, trigger: { hours: 2, before: true } }],
  });
  if (error || !value) throw new Error(`ics: ${error?.message ?? "empty"}`);
  return value;
}

const gcalStamp = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export function googleCalendarUrl(e: CalendarEventInput): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: e.title,
    dates: `${gcalStamp(e.start)}/${gcalStamp(e.end)}`,
    details: e.description ?? "Planned with LetsMeet",
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function eventFor(planId: string, slot: Slot, groupTitle: string): CalendarEventInput {
  return {
    uid: `${planId}-${slot.id}@slotbot`,
    title: `${groupTitle} hangout`,
    start: slot.start,
    end: slot.end,
    description: "Planned with LetsMeet. Can't make it anymore? Tap \"I can't make it\" in the group.",
  };
}

export function icsFilename(groupTitle: string, slot: Slot): string {
  const slug = groupTitle.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").toLowerCase() || "hangout";
  return `${slug}-${slot.start.slice(0, 10)}.ics`;
}
