// SeatWise Events & Show Selection Module (Vanilla JS)

(function () {
  const userBadge = document.getElementById("user-badge");
  const logoutBtn = document.getElementById("logout-btn");
  const errorBox = document.getElementById("events-error");

  const welcomeHeading = document.getElementById("welcome-heading");
  const eventsSection = document.getElementById("events-section");
  const eventsGrid = document.getElementById("events-grid");

  const showsSection = document.getElementById("shows-section");
  const showsList = document.getElementById("shows-list");
  const selectedEventCategory = document.getElementById("selected-event-category");
  const selectedEventHeading = document.getElementById("selected-event-heading");
  const selectedEventDesc = document.getElementById("selected-event-desc");
  const backToEventsBtn = document.getElementById("back-to-events-btn");

  const stepEvents = document.getElementById("step-events");
  const stepShows = document.getElementById("step-shows");

  const myBookingsSection = document.getElementById("my-bookings-section");
  const myBookingsList = document.getElementById("my-bookings-list");

  let loadedEvents = [];

  function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove("hidden");
  }

  function renderEvents(events) {
    eventsGrid.innerHTML = "";

    if (!events || events.length === 0) {
      const empty = document.createElement("p");
      empty.textContent = "No events are currently scheduled.";
      eventsGrid.appendChild(empty);
      return;
    }

    events.forEach(function (ev) {
      const card = document.createElement("article");
      card.className = "event-card";

      const top = document.createElement("div");

      const category = document.createElement("span");
      category.className = "event-category";
      category.textContent = ev.category;
      top.appendChild(category);

      const title = document.createElement("h2");
      title.className = "event-title";
      title.textContent = ev.name;
      top.appendChild(title);

      const desc = document.createElement("p");
      desc.className = "event-meta";
      desc.textContent = ev.description;
      top.appendChild(desc);

      const venue = document.createElement("p");
      venue.className = "event-meta";
      venue.textContent = "Venue: " + ev.venue;
      top.appendChild(venue);

      const firstShow = ev.shows && ev.shows[0];
      if (firstShow) {
        const schedule = document.createElement("p");
        schedule.className = "event-meta";
        const times = ev.shows.map(function (s) {
          return s.date + " at " + s.time;
        });
        schedule.textContent = "Showtimes: " + times.join(" | ");
        top.appendChild(schedule);
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-primary";
      btn.textContent = "Book Seats / View Shows";
      btn.setAttribute("aria-label", "View shows for " + ev.name);
      btn.addEventListener("click", function () {
        selectEvent(ev.eventId, true);
      });

      card.appendChild(top);
      card.appendChild(btn);
      eventsGrid.appendChild(card);
    });
  }

  function selectEvent(eventId, pushHistory) {
    const found = loadedEvents.find(function (ev) {
      return ev.eventId === eventId;
    });

    if (!found) {
      showAllEvents(false);
      return;
    }

    selectedEventCategory.textContent = found.category;
    selectedEventHeading.textContent = found.name;
    selectedEventDesc.textContent = found.description;

    showsList.innerHTML = "";
    found.shows.forEach(function (show) {
      const card = document.createElement("article");
      card.className = "show-card";

      const details = document.createElement("div");

      const showTitle = document.createElement("h3");
      showTitle.style.margin = "0 0 0.4rem";
      showTitle.style.fontSize = "1.05rem";
      showTitle.textContent = found.name + (show.label ? " — " + show.label : "");
      details.appendChild(showTitle);

      const dateLine = document.createElement("p");
      dateLine.className = "event-meta";
      dateLine.textContent = "Date: " + show.date;
      details.appendChild(dateLine);

      const timeLine = document.createElement("p");
      timeLine.className = "event-meta";
      timeLine.textContent = "Showtime: " + show.time;
      details.appendChild(timeLine);

      const venueLine = document.createElement("p");
      venueLine.className = "event-meta";
      venueLine.textContent = "Venue: " + show.venue;
      details.appendChild(venueLine);

      const avail = document.createElement("p");
      avail.className = "availability-text" + (show.availableCount <= 20 ? " low" : "");
      avail.textContent =
        show.availableCount + " of " + show.totalSeats + " seats available";
      details.appendChild(avail);

      const link = document.createElement("a");
      link.href = "seats.html?showId=" + encodeURIComponent(show.showId);
      link.className = "btn btn-primary";
      link.textContent = show.availableCount > 0 ? "Select Show & Pick Seats" : "Sold Out";
      if (show.availableCount <= 0) {
        link.setAttribute("aria-disabled", "true");
      }

      card.appendChild(details);
      card.appendChild(link);
      showsList.appendChild(card);
    });

    eventsSection.classList.add("hidden");
    showsSection.classList.remove("hidden");
    stepEvents.classList.remove("active");
    stepEvents.classList.add("completed");
    stepShows.classList.add("active");

    if (pushHistory) {
      history.pushState({ eventId: eventId }, "", "events.html?eventId=" + encodeURIComponent(eventId));
    }
  }

  function showAllEvents(pushHistory) {
    showsSection.classList.add("hidden");
    eventsSection.classList.remove("hidden");
    stepShows.classList.remove("active");
    stepEvents.classList.remove("completed");
    stepEvents.classList.add("active");

    if (pushHistory) {
      history.pushState({}, "", "events.html");
    }
  }

  function renderMyBookings(bookings) {
    if (!bookings || bookings.length === 0) {
      myBookingsSection.classList.add("hidden");
      return;
    }

    myBookingsSection.classList.remove("hidden");
    myBookingsList.innerHTML = "";

    bookings.forEach(function (booking) {
      const item = document.createElement("div");
      item.className = "booking-history-item";

      const info = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = booking.eventName + " (" + booking.bookingId + ")";
      info.appendChild(title);

      const meta = document.createElement("div");
      meta.className = "event-meta";
      meta.textContent =
        booking.date +
        " at " +
        booking.time +
        " | " +
        booking.venue +
        " | Seats: " +
        booking.seats.join(", ");
      info.appendChild(meta);

      const viewLink = document.createElement("a");
      viewLink.href = "confirmation.html?bookingId=" + encodeURIComponent(booking.bookingId);
      viewLink.className = "btn btn-secondary";
      viewLink.textContent = "View Ticket";

      item.appendChild(info);
      item.appendChild(viewLink);
      myBookingsList.appendChild(item);
    });
  }

  async function loadDashboard() {
    try {
      const response = await fetch("/api/events", { credentials: "same-origin" });
      if (response.status === 401) {
        window.location.replace("login.html");
        return;
      }
      const data = await response.json();
      if (!response.ok) {
        showError(data.error || "Unable to load events.");
        return;
      }

      userBadge.textContent = "Signed in as: " + data.username;
      welcomeHeading.textContent = "Welcome, " + data.username;
      loadedEvents = data.events || [];

      renderEvents(loadedEvents);
      renderMyBookings(data.myBookings || []);

      const params = new URLSearchParams(window.location.search);
      const initialEventId = params.get("eventId");
      if (initialEventId) {
        selectEvent(initialEventId, false);
      }
    } catch (err) {
      showError("Failed to connect to the SeatWise server.");
    }
  }

  backToEventsBtn.addEventListener("click", function () {
    showAllEvents(true);
  });

  window.addEventListener("popstate", function () {
    const params = new URLSearchParams(window.location.search);
    const eventId = params.get("eventId");
    if (eventId) {
      selectEvent(eventId, false);
    } else {
      showAllEvents(false);
    }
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

  loadDashboard();
})();
