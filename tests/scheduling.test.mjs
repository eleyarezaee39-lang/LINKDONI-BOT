import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../src/index.js", import.meta.url), "utf8");
const start = source.indexOf("// PERSIAN_SCHEDULE_CALENDAR_V1");
const end = source.indexOf("async function editScheduleMessage", start);
assert.ok(start >= 0 && end > start, "scheduling helpers must remain in the source");

const helpers = source.slice(start, end);
const runtime = new Function(
  'function adminStyledKeyboard(value) { return value; }\n' +
  helpers +
  '\nreturn { jalaliDateParts, gregorianDayForJalali, persianCalendarKeyboard, scheduleHourKeyboard, scheduleMinuteKeyboard, scheduledEpoch };'
);
const api = runtime();

test("every Jalali month from 1398 through 1410 renders every valid day", () => {
  for (let year = 1398; year <= 1410; year++) {
    for (let month = 1; month <= 12; month++) {
      const first = api.gregorianDayForJalali(year, month, 1);
      const next = month === 12
        ? api.gregorianDayForJalali(year + 1, 1, 1)
        : api.gregorianDayForJalali(year, month + 1, 1);
      const expectedDays = Math.round((next - first) / 86400000);
      const anchor = new Date(first).toISOString().slice(0, 10);
      const keyboard = api.persianCalendarKeyboard(anchor);
      const buttons = keyboard.inline_keyboard.flat().filter((button) =>
        /^schedule_day:\\d{4}-\\d{2}-\\d{2}$/.test(button.callback_data || "")
      );
      assert.equal(buttons.length, expectedDays, `wrong day count for ${year}/${month}`);
      for (const button of buttons) {
        const date = button.callback_data.slice("schedule_day:".length);
        const parts = api.jalaliDateParts(new Date(date + "T12:00:00Z"));
        assert.equal(parts.year, year);
        assert.equal(parts.month, month);
      }
    }
  }
});

test("month navigation always points to a valid first day", () => {
  for (let year = 1398; year <= 1410; year++) {
    for (let month = 1; month <= 12; month++) {
      const date = new Date(api.gregorianDayForJalali(year, month, 1)).toISOString().slice(0, 10);
      const keyboard = api.persianCalendarKeyboard(date);
      const nav = keyboard.inline_keyboard.flat().filter((button) =>
        /^schedule_month:/.test(button.callback_data || "")
      );
      assert.equal(nav.length, 2);
    }
  }
});

test("hour and minute keyboards expose all valid values", () => {
  const hours = api.scheduleHourKeyboard().inline_keyboard.flat()
    .map((button) => button.callback_data).filter((value) => /^schedule_hour:\\d{2}$/.test(value || ""));
  const minutes = api.scheduleMinuteKeyboard("12").inline_keyboard.flat()
    .map((button) => button.callback_data).filter((value) => /^schedule_minute:\\d{2}$/.test(value || ""));
  assert.equal(hours.length, 24);
  assert.equal(new Set(hours).size, 24);
  assert.equal(minutes.length, 60);
  assert.equal(new Set(minutes).size, 60);
});

test("scheduled timestamps preserve Iran local hour and minute", () => {
  for (const [year, month, day, hour, minute] of [
    [1405, 1, 1, "08", "30"],
    [1405, 10, 1, "17", "45"],
    [1406, 12, 29, "23", "59"]
  ]) {
    const iso = new Date(api.gregorianDayForJalali(year, month, day)).toISOString().slice(0, 10);
    const timestamp = api.scheduledEpoch(iso, hour, minute);
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
    }).formatToParts(new Date(timestamp));
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    assert.equal(values.hour, hour);
    assert.equal(values.minute, minute);
  }
});
