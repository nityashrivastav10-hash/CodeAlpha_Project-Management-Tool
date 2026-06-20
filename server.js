const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const url = require("url");

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, "public");
const DATA_DIR = path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");

const sessions = new Map();
const sockets = new Set();

const defaultColumns = ["Todo", "In Progress", "Review", "Done"];
const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    const demoPassword = hashPassword("demo123");
    const now = new Date().toISOString();
    const userA = {
      id: id("usr"),
      name: "Demo Manager",
      email: "demo@taskflow.local",
      passwordSalt: demoPassword.salt,
      passwordHash: demoPassword.hash,
      createdAt: now
    };
    const userB = {
      id: id("usr"),
      name: "Asha Designer",
      email: "asha@taskflow.local",
      passwordSalt: demoPassword.salt,
      passwordHash: demoPassword.hash,
      createdAt: now
    };
    const projectId = id("prj");
    const taskId = id("tsk");
    writeDb({
      users: [userA, userB],
      projects: [
        {
          id: projectId,
          name: "Website Launch",
          description: "Plan design, copy, development, and launch tasks together.",
          ownerId: userA.id,
          columns: defaultColumns,
          members: [
            { userId: userA.id, role: "Owner" },
            { userId: userB.id, role: "Member" }
          ],
          createdAt: now
        }
      ],
      tasks: [
        {
          id: taskId,
          projectId,
          title: "Create landing page wireframe",
          description: "Draft the first pass layout and collect comments from the team.",
          status: "Todo",
          assigneeId: userB.id,
          priority: "High",
          dueDate: "",
          comments: [
            {
              id: id("cmt"),
              userId: userA.id,
              body: "Please add a version for mobile too.",
              createdAt: now
            }
          ],
          createdBy: userA.id,
          createdAt: now,
          updatedAt: now
        }
      ],
      notifications: []
    });
  }
}

function readDb() {
  ensureDb();
  return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
}

function writeDb(db) {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(password, salt, 120000, 32, "sha256").toString("hex");
  return { salt, hash };
}

function publicUser(user) {
  if (!user) return null;
  return { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt };
}

function send(res, status, data, headers = {}) {
  const body = typeof data === "string" ? data : JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": typeof data === "string" ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    ...headers
  });
  res.end(body);
}

function notFound(res) {
  send(res, 404, { error: "Not found" });
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 1_000_000) {
        req.destroy();
        reject(new Error("Request body is too large"));
      }
    });
    req.on("end", () => {
      if (!body) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
  });
}

function authUser(req, db) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  const session = sessions.get(token);
  if (!session) return null;
  return db.users.find(user => user.id === session.userId) || null;
}

function requireAuth(req, res, db) {
  const user = authUser(req, db);
  if (!user) {
    send(res, 401, { error: "Please log in first" });
    return null;
  }
  return user;
}

function isProjectMember(project, userId) {
  return project && project.members.some(member => member.userId === userId);
}

function isProjectOwner(project, userId) {
  return project && (project.ownerId === userId || project.members.some(member => member.userId === userId && member.role === "Owner"));
}

function shapeProject(project, db) {
  const members = project.members
    .map(member => ({ ...member, user: publicUser(db.users.find(user => user.id === member.userId)) }))
    .filter(member => member.user);
  const tasks = db.tasks
    .filter(task => task.projectId === project.id)
    .map(task => shapeTask(task, db));
  return { ...project, members, tasks };
}

function shapeTask(task, db) {
  return {
    ...task,
    assignee: publicUser(db.users.find(user => user.id === task.assigneeId)),
    creator: publicUser(db.users.find(user => user.id === task.createdBy)),
    comments: task.comments.map(comment => ({
      ...comment,
      user: publicUser(db.users.find(user => user.id === comment.userId))
    }))
  };
}

function addNotification(db, userId, text, projectId, taskId) {
  const notification = {
    id: id("ntf"),
    userId,
    text,
    projectId,
    taskId,
    read: false,
    createdAt: new Date().toISOString()
  };
  db.notifications.unshift(notification);
  return notification;
}

function notifyProject(db, project, actorId, text, taskId) {
  const notifications = [];
  project.members.forEach(member => {
    if (member.userId !== actorId) {
      notifications.push(addNotification(db, member.userId, text, project.id, taskId));
    }
  });
  return notifications;
}

function broadcast(type, payload) {
  const message = JSON.stringify({ type, payload, at: new Date().toISOString() });
  for (const socket of sockets) {
    if (!socket.destroyed) sendWs(socket, message);
  }
}

async function handleApi(req, res, parsed) {
  const db = readDb();
  const method = req.method;
  const parts = parsed.pathname.split("/").filter(Boolean);

  try {
    if (method === "POST" && parsed.pathname === "/api/auth/register") {
      const body = await parseBody(req);
      const name = String(body.name || "").trim();
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      if (!name || !email || password.length < 6) {
        return send(res, 400, { error: "Name, email, and 6+ character password are required" });
      }
      if (db.users.some(user => user.email === email)) {
        return send(res, 409, { error: "Email is already registered" });
      }
      const passwordData = hashPassword(password);
      const user = {
        id: id("usr"),
        name,
        email,
        passwordSalt: passwordData.salt,
        passwordHash: passwordData.hash,
        createdAt: new Date().toISOString()
      };
      db.users.push(user);
      writeDb(db);
      const token = id("tok");
      sessions.set(token, { userId: user.id, createdAt: Date.now() });
      return send(res, 201, { token, user: publicUser(user) });
    }

    if (method === "POST" && parsed.pathname === "/api/auth/login") {
      const body = await parseBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const user = db.users.find(item => item.email === email);
      if (!user) return send(res, 401, { error: "Invalid email or password" });
      const passwordData = hashPassword(password, user.passwordSalt);
      if (passwordData.hash !== user.passwordHash) return send(res, 401, { error: "Invalid email or password" });
      const token = id("tok");
      sessions.set(token, { userId: user.id, createdAt: Date.now() });
      return send(res, 200, { token, user: publicUser(user) });
    }

    const user = requireAuth(req, res, db);
    if (!user) return;

    if (method === "GET" && parsed.pathname === "/api/me") {
      return send(res, 200, { user: publicUser(user) });
    }

    if (method === "GET" && parsed.pathname === "/api/users") {
      return send(res, 200, { users: db.users.map(publicUser) });
    }

    if (method === "GET" && parsed.pathname === "/api/projects") {
      const projects = db.projects
        .filter(project => isProjectMember(project, user.id))
        .map(project => ({
          ...project,
          members: project.members.map(member => ({ ...member, user: publicUser(db.users.find(item => item.id === member.userId)) })),
          taskCount: db.tasks.filter(task => task.projectId === project.id).length
        }));
      return send(res, 200, { projects });
    }

    if (method === "POST" && parsed.pathname === "/api/projects") {
      const body = await parseBody(req);
      const name = String(body.name || "").trim();
      const description = String(body.description || "").trim();
      if (!name) return send(res, 400, { error: "Project name is required" });
      const project = {
        id: id("prj"),
        name,
        description,
        ownerId: user.id,
        columns: defaultColumns,
        members: [{ userId: user.id, role: "Owner" }],
        createdAt: new Date().toISOString()
      };
      db.projects.unshift(project);
      writeDb(db);
      broadcast("project:created", { project: shapeProject(project, db) });
      return send(res, 201, { project: shapeProject(project, db) });
    }

    if (method === "GET" && parts[1] === "projects" && parts[2]) {
      const project = db.projects.find(item => item.id === parts[2]);
      if (!isProjectMember(project, user.id)) return send(res, 403, { error: "You are not a member of this project" });
      return send(res, 200, { project: shapeProject(project, db) });
    }

    if (method === "POST" && parts[1] === "projects" && parts[2] && parts[3] === "members") {
      const project = db.projects.find(item => item.id === parts[2]);
      if (!isProjectOwner(project, user.id)) return send(res, 403, { error: "Only project owners can add members" });
      const body = await parseBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const memberUser = db.users.find(item => item.email === email);
      if (!memberUser) return send(res, 404, { error: "No user found with that email" });
      if (!project.members.some(member => member.userId === memberUser.id)) {
        project.members.push({ userId: memberUser.id, role: "Member" });
      }
      addNotification(db, memberUser.id, `${user.name} added you to ${project.name}`, project.id);
      writeDb(db);
      broadcast("project:updated", { project: shapeProject(project, db) });
      return send(res, 200, { project: shapeProject(project, db) });
    }

    if (method === "POST" && parts[1] === "projects" && parts[2] && parts[3] === "tasks") {
      const project = db.projects.find(item => item.id === parts[2]);
      if (!isProjectMember(project, user.id)) return send(res, 403, { error: "You are not a member of this project" });
      const body = await parseBody(req);
      const title = String(body.title || "").trim();
      if (!title) return send(res, 400, { error: "Task title is required" });
      const assigneeId = body.assigneeId && project.members.some(member => member.userId === body.assigneeId) ? body.assigneeId : "";
      const now = new Date().toISOString();
      const task = {
        id: id("tsk"),
        projectId: project.id,
        title,
        description: String(body.description || "").trim(),
        status: defaultColumns.includes(body.status) ? body.status : "Todo",
        assigneeId,
        priority: ["Low", "Medium", "High", "Urgent"].includes(body.priority) ? body.priority : "Medium",
        dueDate: String(body.dueDate || ""),
        comments: [],
        createdBy: user.id,
        createdAt: now,
        updatedAt: now
      };
      db.tasks.unshift(task);
      if (assigneeId && assigneeId !== user.id) addNotification(db, assigneeId, `${user.name} assigned you: ${task.title}`, project.id, task.id);
      notifyProject(db, project, user.id, `${user.name} created a task in ${project.name}`, task.id);
      writeDb(db);
      broadcast("task:created", { projectId: project.id, task: shapeTask(task, db) });
      return send(res, 201, { task: shapeTask(task, db) });
    }

    if (method === "PATCH" && parts[1] === "tasks" && parts[2]) {
      const task = db.tasks.find(item => item.id === parts[2]);
      const project = task && db.projects.find(item => item.id === task.projectId);
      if (!isProjectMember(project, user.id)) return send(res, 403, { error: "You are not a member of this project" });
      const body = await parseBody(req);
      const oldAssignee = task.assigneeId;
      ["title", "description", "dueDate"].forEach(field => {
        if (body[field] !== undefined) task[field] = String(body[field]).trim();
      });
      if (defaultColumns.includes(body.status)) task.status = body.status;
      if (["Low", "Medium", "High", "Urgent"].includes(body.priority)) task.priority = body.priority;
      if (body.assigneeId !== undefined) {
        task.assigneeId = project.members.some(member => member.userId === body.assigneeId) ? body.assigneeId : "";
      }
      task.updatedAt = new Date().toISOString();
      if (task.assigneeId && task.assigneeId !== oldAssignee && task.assigneeId !== user.id) {
        addNotification(db, task.assigneeId, `${user.name} assigned you: ${task.title}`, project.id, task.id);
      }
      notifyProject(db, project, user.id, `${user.name} updated ${task.title}`, task.id);
      writeDb(db);
      broadcast("task:updated", { projectId: project.id, task: shapeTask(task, db) });
      return send(res, 200, { task: shapeTask(task, db) });
    }

    if (method === "POST" && parts[1] === "tasks" && parts[2] && parts[3] === "comments") {
      const task = db.tasks.find(item => item.id === parts[2]);
      const project = task && db.projects.find(item => item.id === task.projectId);
      if (!isProjectMember(project, user.id)) return send(res, 403, { error: "You are not a member of this project" });
      const body = await parseBody(req);
      const commentBody = String(body.body || "").trim();
      if (!commentBody) return send(res, 400, { error: "Comment cannot be empty" });
      const comment = {
        id: id("cmt"),
        userId: user.id,
        body: commentBody,
        createdAt: new Date().toISOString()
      };
      task.comments.push(comment);
      task.updatedAt = new Date().toISOString();
      notifyProject(db, project, user.id, `${user.name} commented on ${task.title}`, task.id);
      writeDb(db);
      broadcast("comment:created", { projectId: project.id, task: shapeTask(task, db) });
      return send(res, 201, { task: shapeTask(task, db) });
    }

    if (method === "GET" && parsed.pathname === "/api/notifications") {
      const notifications = db.notifications.filter(item => item.userId === user.id);
      return send(res, 200, { notifications });
    }

    if (method === "PATCH" && parts[1] === "notifications" && parts[2]) {
      const notification = db.notifications.find(item => item.id === parts[2] && item.userId === user.id);
      if (!notification) return notFound(res);
      notification.read = true;
      writeDb(db);
      return send(res, 200, { notification });
    }

    return notFound(res);
  } catch (error) {
    send(res, 400, { error: error.message || "Request failed" });
  }
}

function serveStatic(req, res, parsed) {
  let filePath = parsed.pathname === "/" ? path.join(PUBLIC_DIR, "index.html") : path.join(PUBLIC_DIR, parsed.pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) return notFound(res);
  fs.readFile(filePath, (error, data) => {
    if (error) return notFound(res);
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": mimeTypes[ext] || "application/octet-stream" });
    res.end(data);
  });
}

function acceptWs(req, socket) {
  const key = req.headers["sec-websocket-key"];
  if (!key) return socket.destroy();
  const parsed = url.parse(req.url, true);
  const token = parsed.query.token;
  const session = sessions.get(token);
  if (!session) return socket.destroy();
  const accept = crypto
    .createHash("sha1")
    .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
    .digest("base64");
  socket.write([
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "",
    ""
  ].join("\r\n"));
  socket.userId = session.userId;
  sockets.add(socket);
  sendWs(socket, JSON.stringify({ type: "connected", payload: { ok: true }, at: new Date().toISOString() }));
  socket.on("data", data => handleWsData(socket, data));
  socket.on("close", () => sockets.delete(socket));
  socket.on("error", () => sockets.delete(socket));
}

function handleWsData(socket, data) {
  const first = data[0];
  const opcode = first & 0x0f;
  if (opcode === 0x8) {
    sockets.delete(socket);
    return socket.end();
  }
  if (opcode !== 0x1) return;
  let offset = 2;
  let length = data[1] & 0x7f;
  if (length === 126) {
    length = data.readUInt16BE(offset);
    offset += 2;
  } else if (length === 127) {
    length = Number(data.readBigUInt64BE(offset));
    offset += 8;
  }
  const mask = data.slice(offset, offset + 4);
  offset += 4;
  const payload = data.slice(offset, offset + length);
  for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i % 4];
}

function sendWs(socket, text) {
  const payload = Buffer.from(text);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  socket.write(Buffer.concat([header, payload]));
}

const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);
  if (parsed.pathname.startsWith("/api/")) return handleApi(req, res, parsed);
  return serveStatic(req, res, parsed);
});

server.on("upgrade", (req, socket) => {
  if (req.url.startsWith("/ws")) return acceptWs(req, socket);
  socket.destroy();
});

server.listen(PORT, () => {
  ensureDb();
  console.log(`TaskFlow is running at http://localhost:${PORT}`);
  console.log("Demo login: demo@taskflow.local / demo123");
});
