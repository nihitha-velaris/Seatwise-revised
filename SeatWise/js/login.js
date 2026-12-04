// SeatWise Login Module (Vanilla JS)

(function () {
  const form = document.getElementById("login-form");
  const usernameInput = document.getElementById("username");
  const passwordInput = document.getElementById("password");
  const errorBox = document.getElementById("login-error");
  const submitBtn = document.getElementById("login-submit");

  function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.remove("hidden");
  }

  function clearError() {
    errorBox.textContent = "";
    errorBox.classList.add("hidden");
  }

  // If user already has an active session, go directly to events page
  async function checkExistingSession() {
    try {
      const response = await fetch("/api/session", { credentials: "same-origin" });
      if (response.ok) {
        window.location.replace("events.html");
      }
    } catch (err) {
      // Stay on login page if session check fails
    }
  }

  form.addEventListener("submit", async function (event) {
    event.preventDefault();
    clearError();

    const username = usernameInput.value.trim();
    const password = passwordInput.value;

    if (!username) {
      showError("Please enter your username.");
      usernameInput.focus();
      return;
    }

    if (!password) {
      showError("Please enter your password.");
      passwordInput.focus();
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Signing in...";

    try {
      const response = await fetch("/api/login", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "SeatWise",
        },
        body: JSON.stringify({ username: username, password: password }),
      });

      const data = await response.json();
      if (!response.ok) {
        showError(data.error || "Login failed. Please check your credentials.");
        submitBtn.disabled = false;
        submitBtn.textContent = "Login";
        return;
      }

      window.location.href = "events.html";
    } catch (err) {
      showError("Unable to reach the server. Please verify the Python server is running.");
      submitBtn.disabled = false;
      submitBtn.textContent = "Login";
    }
  });

  checkExistingSession();
})();
