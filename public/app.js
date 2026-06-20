const state = {
  token: localStorage.getItem("taskflow_token") || "",
  user: JSON.parse(localStorage.getItem("taskflow_user") || "null"),
  projects: [],
  selectedProjectId: localStorage.getItem("taskflow_project") || "",
  selectedProject: null,
  users: [],
  notifications: [],
  authMode: "login",
  modalTask: null,
  showNotifications: false,
  socket: null
};

const columns = ["Todo", "In Progress", "Review", "Done"];
const app = document.querySelector("#app");

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function fmtDate(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong");
  return data;
}

function toast(message) {
  const node = document.createElement("div");
  node.className = "toast";
  node.textContent = message;
  document.body.appendChild(node);
  setTimeout(() => node.remove(), 2800);
}

function saveAuth(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem("taskflow_token", token);
  localStorage.setItem("taskflow_user", JSON.stringify(user));
}

function logout() {
  state.token = "";
  state.user = null;
  state.projects = [];
  state.selectedProject = null;
  localStorage.removeItem("taskflow_token");
  localStorage.removeItem("taskflow_user");
  localStorage.removeItem("taskflow_project");
  if (state.socket) state.socket.close();
  renderAuth();
}

function renderAuth(error = "") {
  const isLogin = state.authMode === "login";
  app.innerHTML = `
    <section class="auth-shell">
      <div class="auth-panel">
        <div class="brand"><span class="mark">TF</span><span>TaskFlow</span></div>
        <h1>Collaborative project boards for focused teams.</h1>
        <p>Create group projects, assign tasks, discuss work inside each card, and see updates instantly across the team.</p>
      </div>
      <form class="auth-card" id="authForm">
        <h2>${isLogin ? "Welcome back" : "Create account"}</h2>
        <p class="muted">${isLogin ? "Demo: demo@taskflow.local / demo123" : "Register a teammate account and invite it to projects."}</p>
        <div class="form">
          ${isLogin ? "" : `<label>Name<input name="name" autocomplete="name" required></label>`}
          <label>Email<input type="email" name="email" autocomplete="email" value="${isLogin ? "demo@taskflow.local" : ""}" required></label>
          <label>Password<input type="password" name="password" autocomplete="${isLogin ? "current-password" : "new-password"}" value="${isLogin ? "demo123" : ""}" required minlength="6"></label>
          <div class="error">${escapeHtml(error)}</div>
          <button class="btn primary" type="submit">${isLogin ? "Log in" : "Register"}</button>
          <button class="link-btn" type="button" id="switchAuth">${isLogin ? "Need an account? Register" : "Already registered? Log in"}</button>
        </div>
      </form>
    </section>
  `;
  document.querySelector("#switchAuth").addEventListener("click", () => {
    state.authMode = isLogin ? "register" : "login";
    renderAuth();
  });
  document.querySelector("#authForm").addEventListener("submit", handleAuth);
}

async function handleAuth(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const payload = Object.fromEntries(form.entries());
  try {
    const endpoint = state.authMode === "login" ? "/api/auth/login" : "/api/auth/register";
    const data = await api(endpoint, { method: "POST", body: JSON.stringify(payload) });
    saveAuth(data.token, data.user);
    await loadApp();
  } catch (error) {
    renderAuth(error.message);
  }
}

async function loadApp() {
  try {
    const [projectsData, usersData, notifData] = await Promise.all([
      api("/api/projects"),
      api("/api/users"),
      api("/api/notifications")
    ]);
    state.projects = projectsData.projects;
    state.users = usersData.users;
    state.notifications = notifData.notifications;
    if (!state.projects.some(project => project.id === state.selectedProjectId)) {
      state.selectedProjectId = state.projects[0]?.id || "";
    }
    if (state.selectedProjectId) await loadProject(state.selectedProjectId, false);
    connectSocket();
    renderApp();
  } catch {
    logout();
  }
}

async function loadProject(projectId, shouldRender = true) {
  if (!projectId) {
    state.selectedProject = null;
    return;
  }
  const data = await api(`/api/projects/${projectId}`);
  state.selectedProject = data.project;
  state.selectedProjectId = projectId;
  localStorage.setItem("taskflow_project", projectId);
  if (shouldRender) renderApp();
}

function connectSocket() {
  if (state.socket || !state.token) return;
  const protocol = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${protocol}://${location.host}/ws?token=${encodeURIComponent(state.token)}`);
  state.socket = socket;
  socket.addEventListener("message", async event => {
    const message = JSON.parse(event.data);
    if (message.type === "connected") return;
    if (message.type.includes(":")) {
      await refreshAfterRealtime(message);
    }
  });
  socket.addEventListener("close", () => {
    state.socket = null;
    if (state.token) setTimeout(connectSocket, 1400);
  });
}

async function refreshAfterRealtime(message) {
  const selectedId = state.selectedProjectId;
  const [projectsData, notifData] = await Promise.all([api("/api/projects"), api("/api/notifications")]);
  state.projects = projectsData.projects;
  state.notifications = notifData.notifications;
  if (selectedId) await loadProject(selectedId, false);
  renderApp();
  const text = message.payload?.task?.title || message.payload?.project?.name || "Live update received";
  toast(text);
}

function renderApp() {
  app.innerHTML = `
    <section class="app-shell">
      <aside class="sidebar">
        <div class="sidebar-top">
          <div class="brand"><span class="mark">TF</span><span>TaskFlow</span></div>
          <div class="user-line">${escapeHtml(state.user?.name)}<br>${escapeHtml(state.user?.email)}</div>
        </div>
        <form class="project-form" id="projectForm">
          <input name="name" placeholder="New group project" required>
          <input name="description" placeholder="Short description">
          <button class="btn primary" type="submit">Create Project</button>
        </form>
        <div class="project-list">
          ${state.projects.map(project => `
            <button class="project-item ${project.id === state.selectedProjectId ? "active" : ""}" data-project="${project.id}">
              <span><strong>${escapeHtml(project.name)}</strong><span>${project.taskCount} tasks</span></span>
              <span class="pill">${project.members.length}</span>
            </button>
          `).join("")}
        </div>
      </aside>
      <section class="main">
        ${renderTopbar()}
        <div class="workspace">
          ${state.selectedProject ? renderBoard() : `<div class="empty"><div><h2>No project yet</h2><p>Create your first group project from the sidebar.</p></div></div>`}
        </div>
      </section>
    </section>
    ${state.modalTask ? renderTaskModal(state.modalTask) : ""}
  `;
  bindAppEvents();
}

function renderTopbar() {
  const unread = state.notifications.filter(item => !item.read).length;
  const project = state.selectedProject;
  return `
    <header class="topbar">
      <div>
        <h1>${project ? escapeHtml(project.name) : "Project Board"}</h1>
        <p>${project ? escapeHtml(project.description || "Group project workspace") : "Create or select a project to begin."}</p>
        ${project ? `<div class="member-strip">${project.members.map(member => `<span class="pill">${escapeHtml(member.user.name)}</span>`).join("")}</div>` : ""}
      </div>
      <div class="topbar-actions">
        ${project ? `<button class="btn" id="newTaskBtn" title="Create task">Add Task</button>` : ""}
        ${project ? `<button class="btn" id="inviteBtn" title="Invite member">Invite</button>` : ""}
        <div class="notif-wrap">
          <button class="btn" id="notifBtn" title="Notifications">Notifications ${unread ? `(${unread})` : ""}</button>
          ${state.showNotifications ? renderNotifications() : ""}
        </div>
        <button class="btn ghost" id="logoutBtn">Logout</button>
      </div>
    </header>
  `;
}

function renderNotifications() {
  const rows = state.notifications.length
    ? state.notifications.map(item => `
      <div class="notification ${item.read ? "" : "unread"}">
        <strong>${escapeHtml(item.text)}</strong>
        <p class="muted">${fmtDate(item.createdAt)}</p>
        ${item.read ? "" : `<button class="link-btn" data-read="${item.id}">Mark read</button>`}
      </div>
    `).join("")
    : `<div class="notification"><span class="muted">No notifications yet.</span></div>`;
  return `<div class="notif-panel">${rows}</div>`;
}

function renderBoard() {
  const project = state.selectedProject;
  return `
    <div class="board">
      ${columns.map(column => {
        const tasks = project.tasks.filter(task => task.status === column);
        return `
          <section class="column">
            <div class="column-header"><span>${column}</span><span class="pill">${tasks.length}</span></div>
            <div class="task-list">
              ${tasks.map(renderTaskCard).join("") || `<p class="muted">No tasks</p>`}
            </div>
          </section>
        `;
      }).join("")}
    </div>
  `;
}

function renderTaskCard(task) {
  return `
    <button class="task-card" data-task="${task.id}">
      <span class="task-title">${escapeHtml(task.title)}</span>
      ${task.description ? `<span class="muted">${escapeHtml(task.description.slice(0, 110))}${task.description.length > 110 ? "..." : ""}</span>` : ""}
      <span class="task-meta">
        <span class="pill ${task.priority.toLowerCase()}">${escapeHtml(task.priority)}</span>
        <span class="pill">${escapeHtml(task.assignee?.name || "Unassigned")}</span>
        ${task.comments.length ? `<span class="pill">${task.comments.length} comments</span>` : ""}
      </span>
    </button>
  `;
}

function renderTaskModal(task) {
  const isNew = task.id === "new";
  const project = state.selectedProject;
  return `
    <div class="modal-backdrop">
      <form class="modal" id="taskForm">
        <div class="modal-header">
          <h2>${isNew ? "Create Task" : "Task Details"}</h2>
          <button class="btn ghost" type="button" id="closeModal">Close</button>
        </div>
        <div class="modal-body form">
          <label>Title<input name="title" value="${escapeHtml(task.title || "")}" required></label>
          <label>Description<textarea name="description">${escapeHtml(task.description || "")}</textarea></label>
          <div class="grid-2">
            <label>Status<select name="status">${columns.map(column => `<option ${task.status === column ? "selected" : ""}>${column}</option>`).join("")}</select></label>
            <label>Assignee<select name="assigneeId">
              <option value="">Unassigned</option>
              ${project.members.map(member => `<option value="${member.user.id}" ${task.assigneeId === member.user.id ? "selected" : ""}>${escapeHtml(member.user.name)}</option>`).join("")}
            </select></label>
            <label>Priority<select name="priority">${["Low", "Medium", "High", "Urgent"].map(priority => `<option ${task.priority === priority ? "selected" : ""}>${priority}</option>`).join("")}</select></label>
            <label>Due date<input type="date" name="dueDate" value="${escapeHtml(task.dueDate || "")}"></label>
          </div>
          <button class="btn primary" type="submit">${isNew ? "Create Task" : "Save Changes"}</button>
          ${isNew ? "" : renderComments(task)}
        </div>
      </form>
    </div>
  `;
}

function renderComments(task) {
  return `
    <section class="comments">
      <h3>Task discussion</h3>
      ${task.comments.map(comment => `
        <div class="comment">
          <strong>${escapeHtml(comment.user?.name || "User")}</strong>
          <p>${escapeHtml(comment.body)}</p>
          <time>${fmtDate(comment.createdAt)}</time>
        </div>
      `).join("") || `<p class="muted">No comments yet.</p>`}
      <div class="grid-2">
        <input id="commentInput" placeholder="Write a comment">
        <button class="btn" type="button" id="commentBtn">Post Comment</button>
      </div>
    </section>
  `;
}

function bindAppEvents() {
  document.querySelector("#projectForm")?.addEventListener("submit", createProject);
  document.querySelectorAll("[data-project]").forEach(button => {
    button.addEventListener("click", () => loadProject(button.dataset.project));
  });
  document.querySelector("#logoutBtn")?.addEventListener("click", logout);
  document.querySelector("#newTaskBtn")?.addEventListener("click", () => {
    state.modalTask = { id: "new", title: "", description: "", status: "Todo", priority: "Medium", assigneeId: "", dueDate: "", comments: [] };
    renderApp();
  });
  document.querySelector("#inviteBtn")?.addEventListener("click", inviteMember);
  document.querySelector("#notifBtn")?.addEventListener("click", () => {
    state.showNotifications = !state.showNotifications;
    renderApp();
  });
  document.querySelectorAll("[data-read]").forEach(button => {
    button.addEventListener("click", async event => {
      event.stopPropagation();
      await api(`/api/notifications/${button.dataset.read}`, { method: "PATCH", body: "{}" });
      state.notifications = (await api("/api/notifications")).notifications;
      renderApp();
    });
  });
  document.querySelectorAll("[data-task]").forEach(button => {
    button.addEventListener("click", () => {
      state.modalTask = state.selectedProject.tasks.find(task => task.id === button.dataset.task);
      renderApp();
    });
  });
  document.querySelector("#closeModal")?.addEventListener("click", () => {
    state.modalTask = null;
    renderApp();
  });
  document.querySelector("#taskForm")?.addEventListener("submit", saveTask);
  document.querySelector("#commentBtn")?.addEventListener("click", postComment);
}

async function createProject(event) {
  event.preventDefault();
  const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
  const data = await api("/api/projects", { method: "POST", body: JSON.stringify(payload) });
  state.projects = (await api("/api/projects")).projects;
  await loadProject(data.project.id, false);
  renderApp();
}

async function inviteMember() {
  const email = prompt("Enter registered teammate email");
  if (!email) return;
  try {
    await api(`/api/projects/${state.selectedProjectId}/members`, { method: "POST", body: JSON.stringify({ email }) });
    await loadProject(state.selectedProjectId, false);
    toast("Member added");
    renderApp();
  } catch (error) {
    toast(error.message);
  }
}

async function saveTask(event) {
  event.preventDefault();
  const payload = Object.fromEntries(new FormData(event.currentTarget).entries());
  try {
    if (state.modalTask.id === "new") {
      await api(`/api/projects/${state.selectedProjectId}/tasks`, { method: "POST", body: JSON.stringify(payload) });
    } else {
      await api(`/api/tasks/${state.modalTask.id}`, { method: "PATCH", body: JSON.stringify(payload) });
    }
    state.modalTask = null;
    await loadProject(state.selectedProjectId, false);
    renderApp();
  } catch (error) {
    toast(error.message);
  }
}

async function postComment() {
  const input = document.querySelector("#commentInput");
  const body = input.value.trim();
  if (!body) return;
  try {
    await api(`/api/tasks/${state.modalTask.id}/comments`, { method: "POST", body: JSON.stringify({ body }) });
    await loadProject(state.selectedProjectId, false);
    state.modalTask = state.selectedProject.tasks.find(task => task.id === state.modalTask.id);
    renderApp();
  } catch (error) {
    toast(error.message);
  }
}

if (state.token && state.user) {
  loadApp();
} else {
  renderAuth();
}
