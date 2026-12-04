#!/usr/bin/env python3
"""
SeatWise – Seat Map Booking Engine Backend
Built strictly with Python 3 standard library.
Handles static file serving, session authentication, event/show listings,
live seat availability, automatic consecutive-seat finding, and thread/file-locked
atomic bookings persisted to bookings.json.
"""

from datetime import datetime, timezone
import fcntl
import hashlib
import hmac
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import threading
import time
from urllib.parse import parse_qs, urlparse


BASE_DIR = Path(__file__).resolve().parent
USERS_FILE = BASE_DIR / "users.json"
BOOKINGS_FILE = BASE_DIR / "bookings.json"

PORT = int(os.environ.get("PORT", "3000"))
HOST = os.environ.get("HOST", "0.0.0.0")

# Seating hall dimensions: 8 rows (A-H) x 10 seats (1-10) = 80 seats total
ROWS = ["A", "B", "C", "D", "E", "F", "G", "H"]
COLS = list(range(1, 11))
TOTAL_SEATS_PER_SHOW = len(ROWS) * len(COLS)
ROW_CENTRE = 5.5  # Exact midpoint between seat 5 and seat 6

# Allowed static frontend paths (prevents exposing server.py, users.json, bookings.json)
ALLOWED_STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/login.html": ("login.html", "text/html; charset=utf-8"),
    "/events.html": ("events.html", "text/html; charset=utf-8"),
    "/seats.html": ("seats.html", "text/html; charset=utf-8"),
    "/summary.html": ("summary.html", "text/html; charset=utf-8"),
    "/confirmation.html": ("confirmation.html", "text/html; charset=utf-8"),
    "/css/style.css": ("css/style.css", "text/css; charset=utf-8"),
    "/js/login.js": ("js/login.js", "application/javascript; charset=utf-8"),
    "/js/events.js": ("js/events.js", "application/javascript; charset=utf-8"),
    "/js/seats.js": ("js/seats.js", "application/javascript; charset=utf-8"),
    "/js/booking.js": ("js/booking.js", "application/javascript; charset=utf-8"),
}

# Sample events and shows stored in Python
EVENTS = [
    {
        "eventId": "evt-1",
        "name": "Interstellar Odyssey (IMAX)",
        "category": "Feature Film",
        "description": "Special 70mm IMAX presentation with full hall seating.",
        "venue": "Grand Cinema - Hall 1",
        "shows": [
            {
                "showId": "show-1",
                "date": "2026-12-12",
                "time": "18:30",
                "venue": "Grand Cinema - Hall 1",
                "label": "Evening Screening (Open Hall)",
            },
            {
                "showId": "show-2",
                "date": "2026-12-12",
                "time": "21:15",
                "venue": "Grand Cinema - Hall 1",
                "label": "Late Night Screening",
            },
        ],
    },
    {
        "eventId": "evt-2",
        "name": "Acoustic Nights: Symphony Live",
        "category": "Live Concert",
        "description": "Chamber ensemble performing film scores and modern classics.",
        "venue": "Harmony Auditorium",
        "shows": [
            {
                "showId": "show-3",
                "date": "2026-12-14",
                "time": "19:30",
                "venue": "Harmony Auditorium",
                "label": "Opening Night (Limited Seats)",
            },
            {
                "showId": "show-4",
                "date": "2026-12-15",
                "time": "19:30",
                "venue": "Harmony Auditorium",
                "label": "Encore Performance",
            },
        ],
    },
    {
        "eventId": "evt-3",
        "name": "The Glass Stage",
        "category": "Theatre Drama",
        "description": "Two-act contemporary stage production with intimate auditorium seating.",
        "venue": "City Playhouse - Main Stage",
        "shows": [
            {
                "showId": "show-5",
                "date": "2026-12-18",
                "time": "17:00",
                "venue": "City Playhouse - Main Stage",
                "label": "Matinee Show",
            },
            {
                "showId": "show-6",
                "date": "2026-12-18",
                "time": "20:00",
                "venue": "City Playhouse - Main Stage",
                "label": "Prime Evening Show",
            },
        ],
    },
]

# Lookup table from showId -> show + event info
SHOW_INDEX = {}
for event in EVENTS:
    for show in event["shows"]:
        SHOW_INDEX[show["showId"]] = {
            "showId": show["showId"],
            "eventId": event["eventId"],
            "eventName": event["name"],
            "category": event["category"],
            "date": show["date"],
            "time": show["time"],
            "venue": show["venue"],
            "label": show.get("label", ""),
        }

# Synchronization primitives
SESSIONS_LOCK = threading.Lock()
BOOKINGS_THREAD_LOCK = threading.Lock()

# In-memory session store: token -> {"username": str, "displayName": str, "createdAt": float}
SESSIONS = {}
SESSION_TTL_SECONDS = 60 * 60 * 8  # 8 hours


class StorageError(Exception):
    """Raised when persistent JSON storage is missing or corrupted."""


def verify_password(plain_password: str, stored_hash: str) -> bool:
    """Verify a password against a pbkdf2_sha256$<iters>$<salt>$<hash> string."""
    try:
        algorithm, iter_str, salt_hex, expected_hex = stored_hash.split("$", 3)
        if algorithm != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
        derived = hashlib.pbkdf2_hmac(
            "sha256",
            plain_password.encode("utf-8"),
            bytes.fromhex(salt_hex),
            iterations,
        ).hex()
        return hmac.compare_digest(derived, expected_hex)
    except Exception:
        return False


def load_users() -> dict:
    """Load user accounts from users.json safely."""
    if not USERS_FILE.exists():
        raise StorageError("User directory file (users.json) is missing.")
    try:
        with USERS_FILE.open("r", encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict) or not isinstance(data.get("users"), list):
            raise StorageError("User directory format is invalid.")
        return {u["username"]: u for u in data["users"] if isinstance(u, dict) and "username" in u}
    except json.JSONDecodeError as exc:
        raise StorageError("User directory file (users.json) contains invalid JSON.") from exc


def _read_bookings_unlocked() -> dict:
    """Read bookings.json; caller must hold BOOKINGS_THREAD_LOCK and file lock if writing."""
    if not BOOKINGS_FILE.exists():
        # Auto-initialize empty bookings store if file was deleted before startup
        initial = {"bookings": []}
        with BOOKINGS_FILE.open("w", encoding="utf-8") as f:
            json.dump(initial, f, indent=2)
        return initial

    try:
        with BOOKINGS_FILE.open("r", encoding="utf-8") as f:
            fcntl.flock(f.fileno(), fcntl.LOCK_SH)
            try:
                content = f.read().strip()
                if not content:
                    raise StorageError("Booking storage file (bookings.json) is empty or corrupted.")
                data = json.loads(content)
            finally:
                fcntl.flock(f.fileno(), fcntl.LOCK_UN)
    except json.JSONDecodeError as exc:
        raise StorageError("Booking storage file (bookings.json) is corrupted and cannot be parsed.") from exc
    except OSError as exc:
        raise StorageError(f"Unable to read booking storage: {exc}") from exc

    if not isinstance(data, dict) or not isinstance(data.get("bookings"), list):
        raise StorageError("Booking storage file (bookings.json) has an invalid structure.")
    return data


def read_bookings_safe() -> dict:
    """Thread-safe and file-locked read of bookings.json."""
    with BOOKINGS_THREAD_LOCK:
        return _read_bookings_unlocked()


def get_booked_seats_for_show(bookings_data: dict, show_id: str) -> set:
    """Return a set of seat IDs (e.g. {'A1', 'D5'}) confirmed for the given show."""
    booked = set()
    for booking in bookings_data.get("bookings", []):
        if booking.get("showId") == show_id and booking.get("status") == "CONFIRMED":
            for seat in booking.get("seats", []):
                booked.add(seat)
    return booked


def parse_seat_id(seat_id: str):
    """Validate and convert seat ID like 'D5' to (row_index, seat_number)."""
    if not isinstance(seat_id, str):
        return None
    cleaned = seat_id.strip().upper()
    if len(cleaned) < 2 or len(cleaned) > 3:
        return None
    row_char = cleaned[0]
    col_part = cleaned[1:]
    if row_char not in ROWS or not col_part.isdigit():
        return None
    col_num = int(col_part)
    if col_num < 1 or col_num > 10:
        return None
    return ROWS.index(row_char), col_num


def sort_seat_ids(seat_ids) -> list:
    """Sort seat IDs in natural theatre order (Row A->H, Seat 1->10)."""
    parsed = []
    for s in seat_ids:
        coords = parse_seat_id(s)
        if coords is not None:
            parsed.append((coords[0], coords[1], f"{ROWS[coords[0]]}{coords[1]}"))
    parsed.sort(key=lambda item: (item[0], item[1]))
    return [item[2] for item in parsed]


def find_seats_for_user(booked_set: set, requested_count: int) -> dict:
    """
    Automatic Consecutive-Seat Finder & Closest Alternative Algorithm.

    Step 1: Check total availability.
    Step 2: Scan each row A-H left-to-right for `requested_count` consecutive
            available seats, choosing the group closest to row centre (5.5).
    Step 3: If no exact consecutive group exists, search for the closest
            available alternative group and explain why consecutive seats
            were unavailable.
    """
    all_available = []
    row_available = {}

    for r_idx, row_label in enumerate(ROWS):
        row_available[row_label] = []
        for col in COLS:
            seat_id = f"{row_label}{col}"
            if seat_id not in booked_set:
                row_available[row_label].append(col)
                all_available.append((r_idx, col, seat_id))

    total_available = len(all_available)
    if total_available < requested_count:
        return {
            "status": "insufficient",
            "availableCount": total_available,
            "error": (
                f"Only {total_available} seat(s) are available for this show, "
                f"so {requested_count} seat(s) cannot be selected."
            ),
        }

    # --- Phase A: Search for consecutive available seats in a single row ---
    if requested_count <= len(COLS):
        best_group = None
        best_distance = None

        # 1. Check each row individually (A through H)
        for row_label in ROWS:
            cols_in_row = row_available[row_label]
            if len(cols_in_row) < requested_count:
                continue

            # 2. Scan available seats in the row from left to right
            for i in range(len(cols_in_row) - requested_count + 1):
                window = cols_in_row[i : i + requested_count]
                # 3. Check if seats are strictly consecutive (e.g. 4, 5, 6, 7)
                if window[-1] - window[0] == requested_count - 1:
                    group_centre = (window[0] + window[-1]) / 2.0
                    distance_to_centre = abs(group_centre - ROW_CENTRE)

                    # 4. Select the group closest to the centre of the row
                    if best_distance is None or distance_to_centre < best_distance:
                        best_distance = distance_to_centre
                        best_group = [f"{row_label}{c}" for c in window]

        # 5. Return the recommended consecutive seats if found
        if best_group is not None:
            return {
                "status": "consecutive",
                "seats": best_group,
                "message": (
                    f"Found {requested_count} consecutive available seat(s) closest to the row centre: "
                    f"{', '.join(best_group)}."
                ),
            }

    # --- Phase B: No exact consecutive group exists -> find closest alternative ---
    # First preference: same row with tightest seat span (if any row has enough seats)
    best_same_row = None
    best_same_row_score = None

    if requested_count <= len(COLS):
        for r_idx, row_label in enumerate(ROWS):
            cols_in_row = row_available[row_label]
            if len(cols_in_row) < requested_count:
                continue
            for i in range(len(cols_in_row) - requested_count + 1):
                window = cols_in_row[i : i + requested_count]
                span = window[-1] - window[0]
                avg_centre_dist = abs((sum(window) / requested_count) - ROW_CENTRE)
                score = (span, avg_centre_dist, r_idx)
                if best_same_row_score is None or score < best_same_row_score:
                    best_same_row_score = score
                    best_same_row = [f"{row_label}{c}" for c in window]

    if best_same_row is not None:
        return {
            "status": "alternative",
            "seats": best_same_row,
            "reason": (
                f"{requested_count} consecutive seats in a single row are currently unavailable. "
                f"We found the closest seats within Row {best_same_row[0][0]}."
            ),
            "message": (
                f"Consecutive seats unavailable. Alternative seats in the same row: "
                f"{', '.join(best_same_row)}."
            ),
        }

    # Second preference: closest cluster across nearby rows (minimizing weighted Manhattan distance)
    best_cluster = None
    best_cluster_score = None

    for anchor_r, anchor_c, _ in all_available:
        # Rank every available seat by proximity to the anchor seat
        ranked = sorted(
            all_available,
            key=lambda item: (
                abs(item[0] - anchor_r) * 2.5 + abs(item[1] - anchor_c),
                abs(item[1] - ROW_CENTRE),
                item[0],
                item[1],
            ),
        )
        chosen = ranked[:requested_count]
        total_dist = sum(
            abs(item[0] - anchor_r) * 2.5 + abs(item[1] - anchor_c) for item in chosen
        )
        centre_bias = sum(abs(item[1] - ROW_CENTRE) for item in chosen) / requested_count
        score = (total_dist, centre_bias, anchor_r, anchor_c)
        if best_cluster_score is None or score < best_cluster_score:
            best_cluster_score = score
            best_cluster = chosen

    recommended = sort_seat_ids([item[2] for item in best_cluster])
    if requested_count > len(COLS):
        reason = (
            f"A single row only has 10 seats, so {requested_count} consecutive seats cannot fit in one row. "
            f"We selected the closest available group of {requested_count} seats."
        )
    else:
        reason = (
            f"No row currently has {requested_count} consecutive seats available. "
            f"We selected the closest available seats grouped together."
        )

    return {
        "status": "alternative",
        "seats": recommended,
        "reason": reason,
        "message": f"Consecutive seats unavailable. Closest alternative: {', '.join(recommended)}.",
    }


def book_seats_atomically(username: str, show_id: str, requested_seats: list) -> tuple:
    """
    Server-side atomic booking with thread lock + exclusive file lock (fcntl.flock).
    Returns (status_code, response_dict).
    """
    show_info = SHOW_INDEX.get(show_id)
    if show_info is None:
        return 404, {"error": "Selected show was not found."}

    normalized = sort_seat_ids(requested_seats)
    if len(normalized) != len(requested_seats) or len(normalized) == 0:
        return 400, {"error": "Invalid or duplicate seat selection provided."}

    with BOOKINGS_THREAD_LOCK:
        if not BOOKINGS_FILE.exists():
            with BOOKINGS_FILE.open("w", encoding="utf-8") as init_f:
                json.dump({"bookings": []}, init_f, indent=2)

        try:
            # Open in r+ mode and acquire exclusive OS lock for the entire read-check-write cycle
            with BOOKINGS_FILE.open("r+", encoding="utf-8") as f:
                fcntl.flock(f.fileno(), fcntl.LOCK_EX)
                try:
                    raw = f.read().strip()
                    if not raw:
                        return 500, {"error": "Booking storage file (bookings.json) is empty or corrupted."}
                    try:
                        data = json.loads(raw)
                    except json.JSONDecodeError:
                        return 500, {"error": "Booking storage file (bookings.json) is corrupted and cannot be read."}

                    if not isinstance(data, dict) or not isinstance(data.get("bookings"), list):
                        return 500, {"error": "Booking storage file (bookings.json) has an invalid structure."}

                    # Check authoritative availability from latest file contents
                    already_booked = get_booked_seats_for_show(data, show_id)
                    conflicts = [seat for seat in normalized if seat in already_booked]
                    if conflicts:
                        return 409, {
                            "error": (
                                f"Seat(s) {', '.join(conflicts)} were just booked by another user. "
                                "Please choose different seats."
                            ),
                            "conflictedSeats": conflicts,
                        }

                    # Create new booking record with unique ID
                    now_utc = datetime.now(timezone.utc)
                    booking_id = f"SW-{now_utc.strftime('%Y%m%d')}-{secrets.token_hex(3).upper()}"
                    new_booking = {
                        "bookingId": booking_id,
                        "username": username,
                        "showId": show_id,
                        "eventName": show_info["eventName"],
                        "date": show_info["date"],
                        "time": show_info["time"],
                        "venue": show_info["venue"],
                        "seats": normalized,
                        "totalSeats": len(normalized),
                        "status": "CONFIRMED",
                        "createdAt": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    }

                    data["bookings"].append(new_booking)

                    # Rewind, write updated JSON, flush and fsync before releasing lock
                    f.seek(0)
                    json.dump(data, f, indent=2)
                    f.write("\n")
                    f.truncate()
                    f.flush()
                    os.fsync(f.fileno())

                    return 201, {"booking": new_booking}
                finally:
                    fcntl.flock(f.fileno(), fcntl.LOCK_UN)
        except OSError as exc:
            return 500, {"error": f"Failed to access booking storage: {exc}"}


class SeatWiseHandler(BaseHTTPRequestHandler):
    """HTTP request handler for SeatWise static pages and JSON APIs."""

    server_version = "SeatWiseHTTP/1.0"

    def log_message(self, format_str, *args):
        # Keep console logs readable during server operation
        print(f"[{self.log_date_time_string()}] {format_str % args}")

    def _is_https_request(self) -> bool:
        proto = self.headers.get("X-Forwarded-Proto", "").lower()
        return proto == "https"

    def _get_session_cookie_token(self):
        cookie_header = self.headers.get("Cookie")
        if not cookie_header:
            return None
        jar = cookies.SimpleCookie()
        try:
            jar.load(cookie_header)
        except Exception:
            return None
        morsel = jar.get("seatwise_session")
        return morsel.value if morsel else None

    def _get_authenticated_user(self):
        token = self._get_session_cookie_token()
        if not token:
            return None
        now = time.time()
        with SESSIONS_LOCK:
            session = SESSIONS.get(token)
            if not session:
                return None
            if now - session["createdAt"] > SESSION_TTL_SECONDS:
                del SESSIONS[token]
                return None
            return session

    def _verify_same_origin_or_xhr(self, require_xhr: bool = False) -> bool:
        """Protect cookie-authenticated POST routes against cross-site requests."""
        origin = self.headers.get("Origin")
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host")
        if origin and host:
            parsed_origin = urlparse(origin)
            origin_host = parsed_origin.netloc
            if origin_host != host:
                return False
        if require_xhr:
            xhr = self.headers.get("X-Requested-With")
            if xhr != "SeatWise" and not (origin and host and urlparse(origin).netloc == host):
                return False
        return True

    def _send_json(self, status_code: int, payload: dict, extra_headers: dict = None):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self):
        length_header = self.headers.get("Content-Length")
        if not length_header:
            return None, "Request body is missing."
        try:
            length = int(length_header)
        except ValueError:
            return None, "Invalid Content-Length header."
        if length <= 0 or length > 65536:
            return None, "Request body size is invalid."
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None, "Request body must be valid JSON."
        if not isinstance(data, dict):
            return None, "JSON payload must be an object."
        return data, None

    def _serve_static_file(self, path: str):
        entry = ALLOWED_STATIC_FILES.get(path)
        if not entry:
            self._send_json(404, {"error": "Resource not found."})
            return

        rel_path, content_type = entry
        target = (BASE_DIR / rel_path).resolve()
        # Verify resolved path remains inside BASE_DIR
        if not str(target).startswith(str(BASE_DIR) + os.sep) or not target.is_file():
            self._send_json(404, {"error": "File not found."})
            return

        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)

        if path == "/api/session":
            user = self._get_authenticated_user()
            if not user:
                self._send_json(401, {"authenticated": False})
                return
            self._send_json(
                200,
                {
                    "authenticated": True,
                    "username": user["username"],
                    "displayName": user["displayName"],
                },
            )
            return

        if path == "/api/events":
            user = self._get_authenticated_user()
            if not user:
                self._send_json(401, {"error": "Authentication required. Please log in."})
                return
            try:
                bookings_data = read_bookings_safe()
            except StorageError as exc:
                self._send_json(500, {"error": str(exc)})
                return

            events_payload = []
            for event in EVENTS:
                shows_payload = []
                for show in event["shows"]:
                    booked = get_booked_seats_for_show(bookings_data, show["showId"])
                    shows_payload.append(
                        {
                            "showId": show["showId"],
                            "date": show["date"],
                            "time": show["time"],
                            "venue": show["venue"],
                            "label": show.get("label", ""),
                            "totalSeats": TOTAL_SEATS_PER_SHOW,
                            "bookedCount": len(booked),
                            "availableCount": TOTAL_SEATS_PER_SHOW - len(booked),
                        }
                    )
                events_payload.append(
                    {
                        "eventId": event["eventId"],
                        "name": event["name"],
                        "category": event["category"],
                        "description": event["description"],
                        "venue": event["venue"],
                        "shows": shows_payload,
                    }
                )

            my_bookings = [
                b
                for b in bookings_data.get("bookings", [])
                if b.get("username") == user["username"]
            ]
            my_bookings.reverse()

            self._send_json(
                200,
                {
                    "username": user["username"],
                    "displayName": user["displayName"],
                    "events": events_payload,
                    "myBookings": my_bookings,
                },
            )
            return

        if path == "/api/seats":
            user = self._get_authenticated_user()
            if not user:
                self._send_json(401, {"error": "Authentication required. Please log in."})
                return

            show_id = (query.get("showId") or [""])[0].strip()
            if not show_id or show_id not in SHOW_INDEX:
                self._send_json(404, {"error": "Invalid or missing show selection."})
                return

            try:
                bookings_data = read_bookings_safe()
            except StorageError as exc:
                self._send_json(500, {"error": str(exc)})
                return

            booked_set = get_booked_seats_for_show(bookings_data, show_id)
            booked_list = sort_seat_ids(booked_set)
            show_info = SHOW_INDEX[show_id]

            self._send_json(
                200,
                {
                    "username": user["username"],
                    "show": show_info,
                    "rows": ROWS,
                    "cols": COLS,
                    "totalSeats": TOTAL_SEATS_PER_SHOW,
                    "bookedSeats": booked_list,
                    "bookedCount": len(booked_list),
                    "availableCount": TOTAL_SEATS_PER_SHOW - len(booked_list),
                },
            )
            return

        if path == "/api/booking":
            user = self._get_authenticated_user()
            if not user:
                self._send_json(401, {"error": "Authentication required. Please log in."})
                return

            booking_id = (query.get("id") or [""])[0].strip()
            if not booking_id:
                self._send_json(400, {"error": "Booking ID is required."})
                return

            try:
                bookings_data = read_bookings_safe()
            except StorageError as exc:
                self._send_json(500, {"error": str(exc)})
                return

            match = None
            for b in bookings_data.get("bookings", []):
                if b.get("bookingId") == booking_id:
                    match = b
                    break

            if match is None:
                self._send_json(404, {"error": "Booking record was not found."})
                return

            if match.get("username") != user["username"]:
                self._send_json(403, {"error": "You do not have permission to view this booking."})
                return

            self._send_json(200, {"booking": match})
            return

        if path.startswith("/api/"):
            self._send_json(404, {"error": "Unknown API endpoint."})
            return

        self._serve_static_file(path)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/login":
            if not self._verify_same_origin_or_xhr(require_xhr=False):
                self._send_json(403, {"error": "Cross-origin request blocked."})
                return

            body, err = self._read_json_body()
            if err:
                self._send_json(400, {"error": err})
                return

            username = body.get("username")
            password = body.get("password")
            if not isinstance(username, str) or not isinstance(password, str):
                self._send_json(400, {"error": "Username and password must be text values."})
                return

            username = username.strip()
            if not username or not password:
                self._send_json(400, {"error": "Please enter both username and password."})
                return

            try:
                users_map = load_users()
            except StorageError as exc:
                self._send_json(500, {"error": str(exc)})
                return

            user_record = users_map.get(username)
            if not user_record or not verify_password(password, user_record.get("passwordHash", "")):
                self._send_json(401, {"error": "Invalid username or password. Please try again."})
                return

            token = secrets.token_urlsafe(32)
            with SESSIONS_LOCK:
                SESSIONS[token] = {
                    "username": user_record["username"],
                    "displayName": user_record.get("displayName", user_record["username"]),
                    "createdAt": time.time(),
                }

            cookie_attrs = [
                f"seatwise_session={token}",
                "HttpOnly",
                "Path=/",
                f"Max-Age={SESSION_TTL_SECONDS}",
            ]
            if self._is_https_request():
                cookie_attrs.extend(["SameSite=None", "Secure", "Partitioned"])
            else:
                cookie_attrs.append("SameSite=Lax")

            self._send_json(
                200,
                {
                    "ok": True,
                    "username": user_record["username"],
                    "displayName": user_record.get("displayName", user_record["username"]),
                },
                extra_headers={"Set-Cookie": "; ".join(cookie_attrs)},
            )
            return

        if path == "/api/logout":
            if not self._verify_same_origin_or_xhr(require_xhr=True):
                self._send_json(403, {"error": "Invalid request origin."})
                return

            token = self._get_session_cookie_token()
            if token:
                with SESSIONS_LOCK:
                    SESSIONS.pop(token, None)

            cookie_attrs = ["seatwise_session=", "HttpOnly", "Path=/", "Max-Age=0"]
            if self._is_https_request():
                cookie_attrs.extend(["SameSite=None", "Secure", "Partitioned"])
            else:
                cookie_attrs.append("SameSite=Lax")

            self._send_json(
                200,
                {"ok": True},
                extra_headers={"Set-Cookie": "; ".join(cookie_attrs)},
            )
            return

        if path == "/api/find-seats":
            if not self._verify_same_origin_or_xhr(require_xhr=True):
                self._send_json(403, {"error": "Invalid request origin."})
                return

            user = self._get_authenticated_user()
            if not user:
                self._send_json(401, {"error": "Authentication required. Please log in."})
                return

            body, err = self._read_json_body()
            if err:
                self._send_json(400, {"error": err})
                return

            show_id = body.get("showId")
            count = body.get("count")

            if not isinstance(show_id, str) or show_id.strip() not in SHOW_INDEX:
                self._send_json(404, {"error": "Invalid or missing show selection."})
                return
            show_id = show_id.strip()

            if isinstance(count, bool) or not isinstance(count, int):
                self._send_json(400, {"error": "Please enter a valid whole number of seats."})
                return

            if count <= 0:
                self._send_json(400, {"error": "Number of seats must be at least 1."})
                return

            if count > TOTAL_SEATS_PER_SHOW:
                self._send_json(
                    400,
                    {"error": f"You can request at most {TOTAL_SEATS_PER_SHOW} seats (hall capacity)."},
                )
                return

            try:
                bookings_data = read_bookings_safe()
            except StorageError as exc:
                self._send_json(500, {"error": str(exc)})
                return

            booked_set = get_booked_seats_for_show(bookings_data, show_id)
            result = find_seats_for_user(booked_set, count)
            if result["status"] == "insufficient":
                self._send_json(400, result)
                return

            self._send_json(200, result)
            return

        if path == "/api/book":
            if not self._verify_same_origin_or_xhr(require_xhr=True):
                self._send_json(403, {"error": "Invalid request origin."})
                return

            user = self._get_authenticated_user()
            if not user:
                self._send_json(401, {"error": "Authentication required. Please log in."})
                return

            body, err = self._read_json_body()
            if err:
                self._send_json(400, {"error": err})
                return

            show_id = body.get("showId")
            seats = body.get("seats")

            if not isinstance(show_id, str) or show_id.strip() not in SHOW_INDEX:
                self._send_json(404, {"error": "Invalid or missing show selection."})
                return
            show_id = show_id.strip()

            if not isinstance(seats, list) or len(seats) == 0:
                self._send_json(400, {"error": "Please select at least one seat to book."})
                return

            if len(seats) > TOTAL_SEATS_PER_SHOW:
                self._send_json(400, {"error": "Too many seats requested."})
                return

            # Validate every seat ID format and reject duplicates
            seen = set()
            validated_seats = []
            for s in seats:
                coords = parse_seat_id(s)
                if coords is None:
                    self._send_json(400, {"error": f"Invalid seat identifier: {s}"})
                    return
                canonical = f"{ROWS[coords[0]]}{coords[1]}"
                if canonical in seen:
                    self._send_json(400, {"error": f"Duplicate seat in request: {canonical}"})
                    return
                seen.add(canonical)
                validated_seats.append(canonical)

            status_code, payload = book_seats_atomically(
                username=user["username"],
                show_id=show_id,
                requested_seats=validated_seats,
            )
            self._send_json(status_code, payload)
            return

        self._send_json(404, {"error": "Unknown API endpoint."})


def run_server():
    server_address = (HOST, PORT)
    httpd = ThreadingHTTPServer(server_address, SeatWiseHandler)
    print(f"SeatWise server running at http://{HOST}:{PORT}/")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down SeatWise server...")
    finally:
        httpd.server_close()


if __name__ == "__main__":
    run_server()
