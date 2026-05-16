#!/usr/bin/env python3
import os
import json
import sqlite3
import re
from http.server import HTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
from datetime import datetime

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
NOTES_DIR = os.path.join(BASE_DIR, 'notes')
BACKUPS_DIR = os.path.join(BASE_DIR, 'backups')
STATIC_DIR = os.path.join(BASE_DIR, 'static')
TEMPLATES_DIR = os.path.join(STATIC_DIR, 'templates')
DB_PATH = os.path.join(BASE_DIR, 'notes.db')

MAX_BACKUPS = 10

def init_dirs():
    for d in [NOTES_DIR, BACKUPS_DIR, STATIC_DIR, TEMPLATES_DIR]:
        os.makedirs(d, exist_ok=True)

def init_db():
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute('''CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts
                 USING fts5(title, content, tokenize='porter')''')
    c.execute('''CREATE TABLE IF NOT EXISTS files
                 (path TEXT PRIMARY KEY, mtime REAL)''')
    c.execute('''CREATE TABLE IF NOT EXISTS links
                 (source_note TEXT, target_note TEXT,
                  PRIMARY KEY (source_note, target_note))''')
    conn.commit()
    conn.close()

def fts_delete(conn, title):
    c = conn.cursor()
    c.execute("DELETE FROM notes_fts WHERE title = ?", (title,))

def fts_insert(conn, title, content):
    c = conn.cursor()
    c.execute("INSERT INTO notes_fts (title, content) VALUES (?, ?)",
              (title, content))

def extract_links(content):
    return re.findall(r'\[\[([^\]]+)\]\]', content)

def update_links(conn, title, content):
    c = conn.cursor()
    c.execute("DELETE FROM links WHERE source_note = ?", (title,))
    links = extract_links(content)
    for target in set(links):
        if target != title:
            c.execute("INSERT OR IGNORE INTO links (source_note, target_note) VALUES (?, ?)",
                      (title, target))

def backup_note(title, content):
    timestamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    backup_name = f"{title}_{timestamp}.md"
    backup_path = os.path.join(BACKUPS_DIR, backup_name)
    with open(backup_path, 'w', encoding='utf-8') as f:
        f.write(content)
    backups = []
    prefix = title + '_'
    for f in os.listdir(BACKUPS_DIR):
        if f.startswith(prefix) and f.endswith('.md'):
            backups.append(f)
    if len(backups) > MAX_BACKUPS:
        backups.sort(key=lambda x: x[len(prefix):-3])
        os.remove(os.path.join(BACKUPS_DIR, backups[0]))

def get_backups(title):
    backups = sorted([f for f in os.listdir(BACKUPS_DIR) if f.startswith(title + '_')], reverse=True)
    return backups[:MAX_BACKUPS]

def index_notes():
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("DELETE FROM notes_fts")
    c.execute("DELETE FROM links")
    for filename in os.listdir(NOTES_DIR):
        if filename.endswith('.md'):
            title = filename[:-3]
            filepath = os.path.join(NOTES_DIR, filename)
            with open(filepath, 'r', encoding='utf-8') as f:
                content = f.read()
            fts_insert(conn, title, content)
            update_links(conn, title, content)
    conn.commit()
    conn.close()

def search_notes(query):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute("""SELECT title, snippet(notes_fts, 1, '<mark>', '</mark>', '...', 20), 
                 snippet(notes_fts, 2, '<mark>', '</mark>', '...', 50)
                 FROM notes_fts WHERE notes_fts MATCH ? ORDER BY rank""", (query,))
    results = [{'title': r[0], 'title_snippet': r[1], 'content_snippet': r[2]} for r in c.fetchall()]
    conn.close()
    return results

def poll_files():
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    changed = []
    for filename in os.listdir(NOTES_DIR):
        if filename.endswith('.md'):
            filepath = os.path.join(NOTES_DIR, filename)
            mtime = os.path.getmtime(filepath)
            c.execute("SELECT mtime FROM files WHERE path=?", (filename,))
            row = c.fetchone()
            if not row or row[0] != mtime:
                title = filename[:-3]
                with open(filepath, 'r', encoding='utf-8') as f:
                    content = f.read()
                c.execute("REPLACE INTO files (path, mtime) VALUES (?, ?)",
                          (filename, mtime))
                fts_delete(conn, title)
                fts_insert(conn, title, content)
                update_links(conn, title, content)
                changed.append(title)
    conn.commit()
    conn.close()
    return changed

class RequestHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', len(body))
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, filepath, content_type='text/html'):
        try:
            with open(filepath, 'rb') as f:
                content = f.read()
            self.send_response(200)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', len(content))
            self.end_headers()
            self.wfile.write(content)
        except FileNotFoundError:
            self.send_response(404)
            self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        params = parse_qs(parsed.query)

        if path == '/':
            self.send_file(os.path.join(BASE_DIR, 'index.html'), 'text/html; charset=utf-8')
        elif path.startswith('/static/'):
            filepath = os.path.join(BASE_DIR, path.lstrip('/'))
            ext = os.path.splitext(filepath)[1]
            ctypes = {'.css': 'text/css', '.js': 'application/javascript', '.md': 'text/plain'}
            self.send_file(filepath, ctypes.get(ext, 'application/octet-stream'))
        elif path == '/api/notes':
            notes = []
            for f in os.listdir(NOTES_DIR):
                if f.endswith('.md'):
                    notes.append(f[:-3])
            self.send_json({'notes': sorted(notes)})
        elif path == '/api/note':
            title = params.get('title', [''])[0]
            filepath = os.path.join(NOTES_DIR, title + '.md')
            if os.path.exists(filepath):
                with open(filepath, 'r', encoding='utf-8') as f:
                    content = f.read()
                self.send_json({'title': title, 'content': content})
            else:
                self.send_json({'error': 'Not found'}, 404)
        elif path == '/api/backlinks':
            title = params.get('title', [''])[0]
            conn = sqlite3.connect(DB_PATH)
            c = conn.cursor()
            c.execute("SELECT source_note FROM links WHERE target_note = ?", (title,))
            backlinks = [row[0] for row in c.fetchall()]
            conn.close()
            self.send_json({'backlinks': backlinks})
        elif path == '/api/graph':
            nodes = []
            edges = []
            for f in os.listdir(NOTES_DIR):
                if f.endswith('.md'):
                    title = f[:-3]
                    nodes.append({'id': title, 'label': title})
            conn = sqlite3.connect(DB_PATH)
            c = conn.cursor()
            c.execute("SELECT DISTINCT source_note, target_note FROM links")
            for row in c.fetchall():
                edges.append({'source': row[0], 'target': row[1]})
            conn.close()
            self.send_json({'nodes': nodes, 'edges': edges})
        elif path == '/api/tags':
            tags = {}
            import re
            for f in os.listdir(NOTES_DIR):
                if f.endswith('.md'):
                    filepath = os.path.join(NOTES_DIR, f)
                    with open(filepath, 'r', encoding='utf-8') as f:
                        content = f.read()
                    for match in re.findall(r'#(\w+)', content):
                        tags[match] = tags.get(match, 0) + 1
            self.send_json({'tags': tags})
        elif path == '/api/search':
            query = params.get('q', [''])[0]
            if query:
                results = search_notes(query)
            else:
                results = []
            self.send_json({'results': results})
        elif path == '/api/templates':
            templates = {}
            for f in os.listdir(TEMPLATES_DIR):
                if f.endswith('.md'):
                    with open(os.path.join(TEMPLATES_DIR, f), 'r', encoding='utf-8') as f:
                        templates[f[:-3]] = f.read()
            self.send_json({'templates': templates})
        elif path == '/api/backups':
            title = params.get('title', [''])[0]
            self.send_json({'backups': get_backups(title)})
        elif path == '/api/poll':
            changed = poll_files()
            self.send_json({'changed': changed})
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(length).decode('utf-8')
        data = json.loads(body) if body else {}

        if path == '/api/note':
            title = data.get('title', '')
            content = data.get('content', '')
            if not title:
                self.send_json({'error': 'Title required'}, 400)
                return
            filepath = os.path.join(NOTES_DIR, title + '.md')
            if os.path.exists(filepath):
                with open(filepath, 'r', encoding='utf-8') as f:
                    old_content = f.read()
                backup_note(title, old_content)
            with open(filepath, 'w', encoding='utf-8') as f:
                f.write(content)
            conn = sqlite3.connect(DB_PATH)
            fts_delete(conn, title)
            fts_insert(conn, title, content)
            update_links(conn, title, content)
            conn.commit()
            conn.close()
            self.send_json({'success': True})
        elif path == '/api/delete':
            title = data.get('title', '')
            filepath = os.path.join(NOTES_DIR, title + '.md')
            if os.path.exists(filepath):
                os.remove(filepath)
                conn = sqlite3.connect(DB_PATH)
                fts_delete(conn, title)
                c = conn.cursor()
                c.execute("DELETE FROM links WHERE source_note = ? OR target_note = ?",
                          (title, title))
                conn.commit()
                conn.close()
                self.send_json({'success': True})
            else:
                self.send_json({'error': 'Not found'}, 404)
        elif path == '/api/backup':
            title = data.get('title', '')
            backup = data.get('backup', '')
            filepath = os.path.join(BACKUPS_DIR, backup)
            if os.path.exists(filepath):
                with open(filepath, 'r', encoding='utf-8') as f:
                    content = f.read()
                self.send_json({'content': content})
            else:
                self.send_json({'error': 'Not found'}, 404)
        else:
            self.send_response(404)
            self.end_headers()

def run_server():
    init_dirs()
    init_db()
    index_notes()
    server = HTTPServer(('localhost', 8000), RequestHandler)
    print('Server running at http://localhost:8000')
    server.serve_forever()

if __name__ == '__main__':
    run_server()
