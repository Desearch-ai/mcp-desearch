/**
 * When things happen, said in the campaign's own time zone, so the assistant
 * never does date math itself. In the e2e it read an approval that expires
 * "2026-12-01T21:25Z" as "2 December", said "today" for a time 24 hours away,
 * and promised "the next 09:00-17:00 window" while it was inside that window.
 *
 * The sending window follows the service's own rule (run-campaign's
 * isWithinSchedule): a sending day, and a whole hour from the start hour up to,
 * not including, the end hour, in the schedule's time zone.
 */

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
const DAY_WORDS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTH_WORDS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function validZone(zone: unknown): zone is string {
    if (typeof zone !== "string" || !zone.trim()) return false;
    try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

interface LocalClock {
    year: number;
    month: number;
    day: number;
    /** 0 = Monday. */
    weekday: number;
    hour: number;
    minute: number;
}

/** The wall clock in a time zone at an instant. */
function clockIn(zone: string, at: number): LocalClock {
    const parts = new Intl.DateTimeFormat("en-US", {
        timeZone: zone,
        year: "numeric",
        month: "numeric",
        day: "numeric",
        weekday: "short",
        hour: "numeric",
        minute: "numeric",
        hourCycle: "h23",
    }).formatToParts(new Date(at));
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
    return {
        year: Number(part("year")),
        month: Number(part("month")),
        day: Number(part("day")),
        weekday: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(part("weekday")),
        hour: Number(part("hour")) % 24,
        minute: Number(part("minute")),
    };
}

const two = (value: number) => String(value).padStart(2, "0");

/** "Tue 2 Dec" for a calendar day `plusDays` after the clock's own day. */
function dayWords(clock: LocalClock, plusDays: number): string {
    const at = new Date(Date.UTC(clock.year, clock.month - 1, clock.day + plusDays));
    return `${DAY_WORDS[(at.getUTCDay() + 6) % 7]} ${at.getUTCDate()} ${MONTH_WORDS[at.getUTCMonth()]}`;
}

/** "Tue 2 Dec, 21:13 (America/Chicago)": an instant as the people in that zone read it; null when it is not one. */
export function localTime(value: unknown, zone: unknown): string | null {
    const at = typeof value === "string" ? Date.parse(value) : NaN;
    if (!Number.isFinite(at)) return null;
    const use = validZone(zone) ? zone : "UTC";
    const clock = clockIn(use, at);
    return `${dayWords(clock, 0)}, ${two(clock.hour)}:${two(clock.minute)} (${use})`;
}

/** "in 24 hours", "in 3 hours 20 minutes", "in 12 minutes", "already expired"; null when it is not a time. */
export function timeLeft(value: unknown, now = Date.now()): string | null {
    const at = typeof value === "string" ? Date.parse(value) : NaN;
    if (!Number.isFinite(at)) return null;
    const minutes = Math.round((at - now) / 60_000);
    if (minutes <= 0) return "already expired";
    if (minutes < 60) return `in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    // Close to whole hours: "in 24 hours" rather than "in 23 hours 59 minutes".
    if (rest <= 2 || rest >= 58) {
        const whole = rest >= 58 ? hours + 1 : hours;
        return `in ${whole} ${whole === 1 ? "hour" : "hours"}`;
    }
    return `in ${hours} ${hours === 1 ? "hour" : "hours"} ${rest} ${rest === 1 ? "minute" : "minutes"}`;
}

export interface SendingWindow {
    /** IANA time zone. */
    timezone: string | null;
    /** "09:00". */
    from: string | null;
    to: string | null;
    /** Day names ("mon"...) or seven booleans from Monday. */
    sending_days?: unknown[];
    /** The service's own answer, when it gave one. */
    in_window_now?: boolean | null;
}

export interface SendingNow {
    sending_now: boolean;
    /** The local time now, "Tue 1 Dec, 14:05 (America/Chicago)". */
    local_now: string;
    /** The next window's start in local time, when it is not sending now. */
    next_window_local: string | null;
    /** One line to say as it is. */
    line: string;
}

function sendingDayIndexes(days: unknown[] | undefined): Set<number> {
    const list = Array.isArray(days) ? days : [];
    if (list.length === 0) return new Set([0, 1, 2, 3, 4, 5, 6]);
    if (list.every((day) => typeof day === "boolean")) {
        return new Set(list.map((on, index) => (on ? index : -1)).filter((index) => index >= 0 && index < 7));
    }
    return new Set(list.map((day) => DAYS.indexOf(String(day).toLowerCase().slice(0, 3) as (typeof DAYS)[number])).filter((index) => index >= 0));
}

const hourOf = (value: string | null): number | null => {
    const match = value?.match(/^([01]\d|2[0-3]):[0-5]\d$/);
    return match ? Number(match[1]) : null;
};

interface OpenWindow {
    zone: string;
    start: number;
    end: number;
    days: Set<number>;
}

function openWindow(window: SendingWindow | null | undefined): OpenWindow | null {
    if (!window) return null;
    const start = hourOf(window.from);
    const end = hourOf(window.to);
    if (!validZone(window.timezone) || start === null || end === null || start >= end) return null;
    const days = sendingDayIndexes(window.sending_days);
    return days.size ? { zone: window.timezone, start, end, days } : null;
}

/** The service's rule: a sending day, and a whole hour from the start hour up to (not including) the end hour. */
function isOpen(window: OpenWindow, at: number): boolean {
    const clock = clockIn(window.zone, at);
    return window.days.has(clock.weekday) && clock.hour >= window.start && clock.hour < window.end;
}

/**
 * Whether a campaign sends now, and if not, when it next can, in its own time zone. With the sending
 * account's own hours (`account`), it sends only while both are open, as the service does. Null when
 * the campaign's window is not known (no time zone or hours).
 */
export function sendingNow(window: SendingWindow, now = Date.now(), next_messages = "The first messages", account: SendingWindow | null = null): SendingNow | null {
    const own = openWindow(window);
    if (!own) return null;
    const limits = openWindow(account);
    const zone = own.zone;
    const clock = clockIn(zone, now);
    const localNow = `${dayWords(clock, 0)}, ${two(clock.hour)}:${two(clock.minute)} (${zone})`;
    const hours = `${window.from}–${window.to}`;
    const bothOpen = (at: number) => isOpen(own, at) && (!limits || isOpen(limits, at));
    const sending = typeof window.in_window_now === "boolean" ? window.in_window_now : bothOpen(now);
    if (sending) {
        return {
            sending_now: true,
            local_now: localNow,
            next_window_local: null,
            line: `Sending now: it is ${localNow}, inside the sending hours ${hours}; messages leave in small batches every few minutes.`,
        };
    }
    // The next whole hour when every window is open, up to eight days ahead.
    const firstHour = Math.ceil(now / 3_600_000) * 3_600_000;
    for (let step = 0; step <= 24 * 8; step += 1) {
        const at = firstHour + step * 3_600_000;
        if (!bothOpen(at)) continue;
        const then = clockIn(zone, at);
        const plus = Math.round((Date.UTC(then.year, then.month - 1, then.day) - Date.UTC(clock.year, clock.month - 1, clock.day)) / 86_400_000);
        const minutesAway = Math.round((at - now) / 60_000);
        const hoursAway = Math.round(minutesAway / 60);
        const away =
            minutesAway < 60
                ? `in ${minutesAway} ${minutesAway === 1 ? "minute" : "minutes"}`
                : hoursAway < 36
                  ? `in about ${hoursAway} ${hoursAway === 1 ? "hour" : "hours"}`
                  : `in about ${Math.round(minutesAway / 1440)} days`;
        const next = `${dayWords(clock, plus)} at ${two(then.hour)}:${two(then.minute)} (${zone})`;
        return {
            sending_now: false,
            local_now: localNow,
            next_window_local: next,
            line: `Not sending right now: it is ${localNow}, outside the sending hours ${hours}${limits ? " or the sending account's own hours" : ""}. ${next_messages} go out ${plus === 0 ? "today, " : plus === 1 ? "tomorrow, " : "on "}${next}, ${away}.`,
        };
    }
    return null;
}

/**
 * The sending account's own hours, when they cap a campaign's: "Your sending account sends 09:00-21:00
 * (America/New_York); this campaign sends inside that." Null when they are the same or unknown.
 */
export function accountLimitsLine(window: SendingWindow, account: SendingWindow | null | undefined): string | null {
    if (!account || !openWindow(account) || !openWindow(window)) return null;
    if (account.timezone === window.timezone && account.from === window.from && account.to === window.to) return null;
    return `The sending account's own hours, ${account.from}–${account.to} (${account.timezone}), also apply: messages go out only while both are open.`;
}
