// SeatWise Booking Summary & Confirmation Module (Vanilla JS)

(function () {
  const userBadge = document.getElementById("user-badge");
  const logoutBtn = document.getElementById("logout-btn");
  const params = new URLSearchParams(window.location.search);

  function renderSeatChips(container, seats) {
    container.innerHTML = "";
    const wrapper = document.createElement("div");
    wrapper.className = "seat-chips";
    seats.forEach(function (seatId) {
      const chip = document.createElement("span");
      chip.className = "seat-chip";
      chip.textContent = seatId;
      wrapper.appendChild(chip);
    });
    container.appendChild(wrapper);
  }

  if (logoutBtn) {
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
  }

  // --- Page Mode 1: Booking Summary (summary.html) ---
  const summaryTable = document.getElementById("summary-table");
  if (summaryTable) {
    const summaryError = document.getElementById("summary-error");
    const sumUsername = document.getElementById("sum-username");
    const sumEvent = document.getElementById("sum-event");
    const sumDate = document.getElementById("sum-date");
    const sumTime = document.getElementById("sum-time");
    const sumVenue = document.getElementById("sum-venue");
    const sumSeats = document.getElementById("sum-seats");
    const sumTotal = document.getElementById("sum-total");
    const confirmBtn = document.getElementById("confirm-booking-btn");
    const goBackBtn = document.getElementById("go-back-btn");

    const showId = (params.get("showId") || "").trim();
    const rawSeats = (params.get("seats") || "").trim();
    const selectedSeats = rawSeats
      ? rawSeats
          .split(",")
          .map(function (s) {
            return s.trim().toUpperCase();
          })
          .filter(Boolean)
      : [];

    function showSummaryError(message) {
      summaryError.textContent = message;
      summaryError.classList.remove("hidden");
    }

    goBackBtn.addEventListener("click", function () {
      if (!showId) {
        window.location.href = "events.html";
        return;
      }
      window.location.href =
        "seats.html?showId=" +
        encodeURIComponent(showId) +
        "&seats=" +
        encodeURIComponent(selectedSeats.join(","));
    });

    async function initSummary() {
      if (!showId || selectedSeats.length === 0) {
        confirmBtn.disabled = true;
        showSummaryError("Missing show or seat selection. Please go back and select your seats.");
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
          confirmBtn.disabled = true;
          showSummaryError(data.error || "Could not verify show details.");
          return;
        }

        userBadge.textContent = "Signed in as: " + data.username;
        sumUsername.textContent = data.username;
        sumEvent.textContent = data.show.eventName;
        sumDate.textContent = data.show.date;
        sumTime.textContent = data.show.time;
        sumVenue.textContent = data.show.venue;
        renderSeatChips(sumSeats, selectedSeats);
        sumTotal.textContent = String(selectedSeats.length);

        const bookedSet = new Set(data.bookedSeats || []);
        const conflicts = selectedSeats.filter(function (s) {
          return bookedSet.has(s);
        });
        if (conflicts.length > 0) {
          confirmBtn.disabled = true;
          showSummaryError(
            "Seat(s) " +
              conflicts.join(", ") +
              " were already booked by another user. Please go back and select available seats."
          );
        }
      } catch (err) {
        confirmBtn.disabled = true;
        showSummaryError("Unable to reach the SeatWise server.");
      }
    }

    confirmBtn.addEventListener("click", async function () {
      summaryError.classList.add("hidden");
      confirmBtn.disabled = true;
      confirmBtn.textContent = "Confirming...";

      try {
        const response = await fetch("/api/book", {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "SeatWise",
          },
          body: JSON.stringify({
            showId: showId,
            seats: selectedSeats,
          }),
        });

        if (response.status === 401) {
          window.location.replace("login.html");
          return;
        }

        const data = await response.json();
        if (!response.ok) {
          showSummaryError(data.error || "Booking could not be completed.");
          confirmBtn.disabled = response.status === 409;
          confirmBtn.textContent = "Confirm Booking";
          return;
        }

        window.location.href =
          "confirmation.html?bookingId=" + encodeURIComponent(data.booking.bookingId);
      } catch (err) {
        showSummaryError("Network error while confirming booking. Please try again.");
        confirmBtn.disabled = false;
        confirmBtn.textContent = "Confirm Booking";
      }
    });

    initSummary();
  }

  // --- Page Mode 2: Booking Confirmation (confirmation.html) ---
  const confirmationTable = document.getElementById("confirmation-table");
  if (confirmationTable) {
    const confError = document.getElementById("confirmation-error");
    const confId = document.getElementById("conf-id");
    const confStatus = document.getElementById("conf-status");
    const confUsername = document.getElementById("conf-username");
    const confEvent = document.getElementById("conf-event");
    const confDatetime = document.getElementById("conf-datetime");
    const confVenue = document.getElementById("conf-venue");
    const confSeats = document.getElementById("conf-seats");
    const confTotal = document.getElementById("conf-total");

    const bookingId = (params.get("bookingId") || "").trim();

    function showConfError(message) {
      confError.textContent = message;
      confError.classList.remove("hidden");
      confirmationTable.classList.add("hidden");
    }

    async function loadConfirmation() {
      if (!bookingId) {
        showConfError("No Booking ID was provided.");
        return;
      }

      try {
        const response = await fetch("/api/booking?id=" + encodeURIComponent(bookingId), {
          credentials: "same-origin",
        });

        if (response.status === 401) {
          window.location.replace("login.html");
          return;
        }

        const data = await response.json();
        if (!response.ok) {
          showConfError(data.error || "Unable to load booking confirmation.");
          return;
        }

        const booking = data.booking;
        userBadge.textContent = "Signed in as: " + booking.username;

        confId.textContent = booking.bookingId;
        confId.style.fontWeight = "700";

        const badge = document.createElement("span");
        badge.className = "status-badge";
        badge.textContent = booking.status;
        confStatus.innerHTML = "";
        confStatus.appendChild(badge);

        confUsername.textContent = booking.username;
        confEvent.textContent = booking.eventName;
        confDatetime.textContent = booking.date + " at " + booking.time;
        confVenue.textContent = booking.venue;
        renderSeatChips(confSeats, booking.seats || []);
        confTotal.textContent = String(booking.totalSeats);
      } catch (err) {
        showConfError("Unable to reach the SeatWise server.");
      }
    }

    loadConfirmation();
  }
})();
