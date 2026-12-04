// SeatWise Interactive Seating Layout, Auto-Finder & Live Polling (Vanilla JS)

(function () {
  const ROWS = ["A", "B", "C", "D", "E", "F", "G", "H"];
  const COLS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const POLL_INTERVAL_MS = 3000;

  const userBadge = document.getElementById("user-badge");
  const logoutBtn = document.getElementById("logout-btn");
  const showHeading = document.getElementById("show-heading");
  const showMeta = document.getElementById("show-meta");
  const backToShowsLink = document.getElementById("back-to-shows-link");

  const alertBox = document.getElementById("seats-alert");
  const noticeBox = document.getElementById("seats-notice");
  const seatGrid = document.getElementById("seat-grid");
  const availabilityCounts = document.getElementById("availability-counts");
  const liveRefreshInfo = document.getElementById("live-refresh-info");

  const finderForm = document.getElementById("finder-form");
  const seatCountInput = document.getElementById("seat-count-input");
  const findSeatsBtn = document.getElementById("find-seats-btn");
  const finderFeedback = document.getElementById("finder-feedback");

  const altBox = document.getElementById("alternative-confirm-box");
  const altReason = document.getElementById("alternative-reason");
  const altSeatsText = document.getElementById("alternative-seats-text");
  const acceptAltBtn = document.getElementById("accept-alternative-btn");
  const declineAltBtn = document.getElementById("decline-alternative-btn");

  const selectedCountEl = document.getElementById("selected-count");
  const selectedSeatsList = document.getElementById("selected-seats-list");
  const proceedBtn = document.getElementById("proceed-summary-btn");
  const clearBtn = document.getElementById("clear-selection-btn");

  const params = new URLSearchParams(window.location.search);
  const showId = (params.get("showId") || "").trim();

  let bookedSeats = new Set();
  let selectedSeats = new Set();
  let pendingAlternativeSeats = [];
  let seatButtons = {}; // Map of seatId -> HTMLButtonElement
  let gridBuilt = false;
  let pollTimer = null;

  function showAlert(message) {
    alertBox.textContent = message;
    alertBox.classList.remove("hidden");
  }

  function clearAlert() {
    alertBox.textContent = "";
    alertBox.classList.add("hidden");
  }

  function showNotice(message) {
    noticeBox.textContent = message;
    noticeBox.classList.remove("hidden");
  }

  function showFinderMessage(type, message) {
    finderFeedback.className = "alert " + (type === "error" ? "alert-error" : "alert-info");
    finderFeedback.textContent = message;
    finderFeedback.classList.remove("hidden");
  }

  function hideFinderMessage() {
    finderFeedback.classList.add("hidden");
    finderFeedback.textContent = "";
  }

  function hideAlternativeBox() {
    altBox.classList.add("hidden");
    pendingAlternativeSeats = [];
  }

  function getSortedSelectedSeats() {
    const result = [];
    ROWS.forEach(function (row) {
      COLS.forEach(function (col) {
        const id = row + col;
        if (selectedSeats.has(id)) {
          result.push(id);
        }
      });
    });
    return result;
  }

  function buildSeatGridOnce() {
    seatGrid.innerHTML = "";
    seatButtons = {};

    ROWS.forEach(function (rowLabel, rowIndex) {
      const rowDiv = document.createElement("div");
      rowDiv.className = "seat-row";

      const labelSpan = document.createElement("span");
      labelSpan.className = "row-label";
      labelSpan.textContent = rowLabel;
      labelSpan.setAttribute("aria-hidden", "true");
      rowDiv.appendChild(labelSpan);

      COLS.forEach(function (colNum, colIndex) {
        // Visual aisle gap between seats 5 and 6
        if (colNum === 6) {
          const aisle = document.createElement("span");
          aisle.className = "aisle-gap";
          aisle.setAttribute("aria-hidden", "true");
          rowDiv.appendChild(aisle);
        }

        const seatId = rowLabel + colNum;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "seat-btn available";
        btn.dataset.seat = seatId;
        btn.dataset.rowIndex = String(rowIndex);
        btn.dataset.colIndex = String(colIndex);

        const idSpan = document.createElement("span");
        idSpan.textContent = seatId;

        const symbolSpan = document.createElement("span");
        symbolSpan.className = "seat-symbol";
        symbolSpan.setAttribute("aria-hidden", "true");
        symbolSpan.textContent = "\u25CB";

        btn.appendChild(idSpan);
        btn.appendChild(symbolSpan);

        btn.addEventListener("click", function () {
          toggleSeat(seatId);
        });

        // Keyboard arrow navigation within the 8x10 grid
        btn.addEventListener("keydown", function (event) {
          handleGridArrowKey(event, rowIndex, colIndex);
        });

        seatButtons[seatId] = btn;
        rowDiv.appendChild(btn);
      });

      seatGrid.appendChild(rowDiv);
    });

    gridBuilt = true;
  }

  function handleGridArrowKey(event, rowIndex, colIndex) {
    let nextRow = rowIndex;
    let nextCol = colIndex;

    if (event.key === "ArrowRight") {
      nextCol = Math.min(COLS.length - 1, colIndex + 1);
    } else if (event.key === "ArrowLeft") {
      nextCol = Math.max(0, colIndex - 1);
    } else if (event.key === "ArrowDown") {
      nextRow = Math.min(ROWS.length - 1, rowIndex + 1);
    } else if (event.key === "ArrowUp") {
      nextRow = Math.max(0, rowIndex - 1);
    } else {
      return;
    }

    event.preventDefault();
    const targetId = ROWS[nextRow] + COLS[nextCol];
    const targetBtn = seatButtons[targetId];
    if (targetBtn) {
      targetBtn.focus();
    }
  }

  function toggleSeat(seatId) {
    if (bookedSeats.has(seatId)) {
      return;
    }

    if (selectedSeats.has(seatId)) {
      selectedSeats.delete(seatId);
    } else {
      selectedSeats.add(seatId);
    }

    updateSeatGridUI();
  }

  function updateSeatGridUI() {
    if (!gridBuilt) {
      return;
    }

    ROWS.forEach(function (rowLabel) {
      COLS.forEach(function (colNum) {
        const seatId = rowLabel + colNum;
        const btn = seatButtons[seatId];
        if (!btn) return;

        const symbolSpan = btn.querySelector(".seat-symbol");
        if (bookedSeats.has(seatId)) {
          btn.className = "seat-btn booked";
          btn.disabled = true;
          btn.removeAttribute("aria-pressed");
          btn.setAttribute("aria-label", "Row " + rowLabel + " Seat " + colNum + ", Booked");
          if (symbolSpan) symbolSpan.textContent = "\u2715";
        } else if (selectedSeats.has(seatId)) {
          btn.className = "seat-btn selected";
          btn.disabled = false;
          btn.setAttribute("aria-pressed", "true");
          btn.setAttribute("aria-label", "Row " + rowLabel + " Seat " + colNum + ", Selected");
          if (symbolSpan) symbolSpan.textContent = "\u2713";
        } else {
          btn.className = "seat-btn available";
          btn.disabled = false;
          btn.setAttribute("aria-pressed", "false");
          btn.setAttribute("aria-label", "Row " + rowLabel + " Seat " + colNum + ", Available");
          if (symbolSpan) symbolSpan.textContent = "\u25CB";
        }
      });
    });

    const sorted = getSortedSelectedSeats();
    selectedCountEl.textContent = String(sorted.length);

    selectedSeatsList.innerHTML = "";
    if (sorted.length === 0) {
      const emptyText = document.createElement("span");
      emptyText.style.color = "var(--text-muted)";
      emptyText.textContent = "None selected";
      selectedSeatsList.appendChild(emptyText);
      proceedBtn.disabled = true;
      clearBtn.disabled = true;
    } else {
      sorted.forEach(function (seatId) {
        const chip = document.createElement("span");
        chip.className = "seat-chip";
        chip.textContent = seatId;
        selectedSeatsList.appendChild(chip);
      });
      proceedBtn.disabled = false;
      clearBtn.disabled = false;
    }

    const totalSeats = ROWS.length * COLS.length;
    const bookedCount = bookedSeats.size;
    const availableCount = totalSeats - bookedCount;
    availabilityCounts.textContent =
      "Available: " + availableCount + " | Selected: " + sorted.length + " | Booked: " + bookedCount;
  }

  function applyPreselectedSeatsFromUrl() {
    const preselected = params.get("seats");
    if (!preselected) return;
    preselected.split(",").forEach(function (raw) {
      const seatId = raw.trim().toUpperCase();
      if (seatButtons[seatId] && !bookedSeats.has(seatId)) {
        selectedSeats.add(seatId);
      }
    });
  }

  async function fetchSeatData(isInitial) {
    if (!showId) {
      showHeading.textContent = "Show Not Found";
      showAlert("No show was selected. Please return to Events and pick a show.");
      return;
    }

    try {
      const response = await fetch("/api/seats?showId=" + encodeURIComponent(showId), {
        credentials: "same-origin",
      });

      if (response.status === 401) {
        window.location.replace("login.html");
        return;
      }

      const data = await response.json();
      if (!response.ok) {
        showAlert(data.error || "Unable to load seating layout.");
        if (isInitial) {
          showHeading.textContent = "Unavailable Show";
        }
        return;
      }

      clearAlert();

      if (isInitial) {
        userBadge.textContent = "Signed in as: " + data.username;
        showHeading.textContent = data.show.eventName;
        showMeta.textContent =
          "Date: " + data.show.date + " | Showtime: " + data.show.time + " | Venue: " + data.show.venue;
        backToShowsLink.href = "events.html?eventId=" + encodeURIComponent(data.show.eventId);
        buildSeatGridOnce();
      }

      const latestBooked = new Set(data.bookedSeats || []);
      const removedConflicts = [];

      // If any currently selected seat was booked by another user, remove and notify
      selectedSeats.forEach(function (seatId) {
        if (latestBooked.has(seatId)) {
          selectedSeats.delete(seatId);
          removedConflicts.push(seatId);
        }
      });

      bookedSeats = latestBooked;

      if (isInitial) {
        applyPreselectedSeatsFromUrl();
      }

      if (removedConflicts.length > 0) {
        showNotice(
          "Seat(s) " +
            removedConflicts.join(", ") +
            " were just booked by another user and removed from your selection."
        );
      }

      // Also check if pending alternative seats became stale
      if (pendingAlternativeSeats.length > 0) {
        const staleAlt = pendingAlternativeSeats.some(function (s) {
          return bookedSeats.has(s);
        });
        if (staleAlt) {
          hideAlternativeBox();
        }
      }

      updateSeatGridUI();
      const now = new Date();
      liveRefreshInfo.textContent = "Last updated: " + now.toLocaleTimeString();
    } catch (err) {
      if (isInitial) {
        showAlert("Failed to connect to the SeatWise server.");
      }
    }
  }

  finderForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    hideFinderMessage();
    hideAlternativeBox();

    const rawValue = seatCountInput.value.trim();
    if (!rawValue || !/^-?\d+$/.test(rawValue)) {
      showFinderMessage("error", "Please enter a valid whole number of seats.");
      seatCountInput.focus();
      return;
    }

    const count = parseInt(rawValue, 10);
    if (count <= 0) {
      showFinderMessage("error", "Please enter at least 1 seat.");
      seatCountInput.focus();
      return;
    }

    if (count > 80) {
      showFinderMessage("error", "Maximum hall capacity is 80 seats.");
      seatCountInput.focus();
      return;
    }

    findSeatsBtn.disabled = true;
    findSeatsBtn.textContent = "Searching...";

    try {
      const response = await fetch("/api/find-seats", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "SeatWise",
        },
        body: JSON.stringify({ showId: showId, count: count }),
      });

      if (response.status === 401) {
        window.location.replace("login.html");
        return;
      }

      const data = await response.json();
      if (!response.ok) {
        showFinderMessage("error", data.error || "Could not find matching seats.");
        return;
      }

      if (data.status === "consecutive") {
        // Select consecutive recommended seats so user can review before proceeding
        selectedSeats = new Set(data.seats || []);
        updateSeatGridUI();
        showFinderMessage("info", data.message);
      } else if (data.status === "alternative") {
        // Ask user to confirm before applying non-consecutive alternative seats
        pendingAlternativeSeats = data.seats || [];
        altReason.textContent = data.reason || "Consecutive seats were unavailable.";
        altSeatsText.textContent = pendingAlternativeSeats.join(", ");
        altBox.classList.remove("hidden");
      }
    } catch (err) {
      showFinderMessage("error", "Unable to reach the seat-finder service.");
    } finally {
      findSeatsBtn.disabled = false;
      findSeatsBtn.textContent = "Find Best Seats";
    }
  });

  acceptAltBtn.addEventListener("click", function () {
    if (pendingAlternativeSeats.length === 0) return;
    selectedSeats = new Set(
      pendingAlternativeSeats.filter(function (s) {
        return !bookedSeats.has(s);
      })
    );
    const chosen = getSortedSelectedSeats();
    hideAlternativeBox();
    updateSeatGridUI();
    showFinderMessage("info", "Selected alternative seats: " + chosen.join(", ") + ".");
  });

  declineAltBtn.addEventListener("click", function () {
    hideAlternativeBox();
    showFinderMessage("info", "Alternative seats were not applied. Your previous selection was kept.");
  });

  clearBtn.addEventListener("click", function () {
    selectedSeats.clear();
    hideFinderMessage();
    hideAlternativeBox();
    updateSeatGridUI();
  });

  proceedBtn.addEventListener("click", function () {
    const sorted = getSortedSelectedSeats();
    if (sorted.length === 0) {
      showAlert("Please select at least one seat before proceeding.");
      return;
    }
    const targetUrl =
      "summary.html?showId=" +
      encodeURIComponent(showId) +
      "&seats=" +
      encodeURIComponent(sorted.join(","));
    window.location.href = targetUrl;
  });

  logoutBtn.addEventListener("click", async function () {
    try {
      await fetch("/api/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-Requested-With": "SeatWise" },
      });
    } finally {
      window.location.replace("login.html");
    }
  });

  // Initial load + 3-second live polling
  fetchSeatData(true).then(function () {
    if (showId) {
      pollTimer = window.setInterval(function () {
        fetchSeatData(false);
      }, POLL_INTERVAL_MS);
    }
  });

  window.addEventListener("beforeunload", function () {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
    }
  });
})();
