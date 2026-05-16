class KnowledgeBase {
    constructor() {
        this.currentNote = null;
        this.notes = [];
        this.tags = {};
        this.showingGraph = false;
        this.init();
    }

    async init() {
        this.bindEvents();
        await this.loadNotes();
        await this.loadTags();
        this.startPolling();
        this.startAutoSave();
    }

    bindEvents() {
        document.getElementById('newNoteBtn').addEventListener('click', () => this.newNote());
        document.getElementById('saveBtn').addEventListener('click', () => this.saveNote());
        document.getElementById('deleteBtn').addEventListener('click', () => this.deleteNote());
        document.getElementById('historyBtn').addEventListener('click', () => this.showHistory());
        document.getElementById('closeHistory').addEventListener('click', () => this.hideHistory());
        document.getElementById('toggleGraph').addEventListener('click', () => this.toggleGraph());
        document.getElementById('refreshGraph').addEventListener('click', () => this.loadGraph());
        document.getElementById('searchInput').addEventListener('input', (e) => this.search(e.target.value));

        document.querySelectorAll('.btn-template').forEach(btn => {
            btn.addEventListener('click', () => this.createFromTemplate(btn.dataset.template));
        });

        document.getElementById('editor').addEventListener('input', () => this.updatePreview());
        document.getElementById('preview').addEventListener('click', (e) => {
            if (e.target.classList.contains('wikilink')) {
                this.openNote(e.target.dataset.title);
            }
        });

        document.getElementById('searchInput').addEventListener('focus', () => {
            document.getElementById('searchResults').classList.add('active');
        });

        document.addEventListener('click', (e) => {
            if (!e.target.closest('.search-box')) {
                document.getElementById('searchResults').classList.remove('active');
            }
        });
    }

    async loadNotes() {
        const res = await fetch('/api/notes');
        const data = await res.json();
        this.notes = data.notes;
        this.renderNoteList();
        this.updateStats();
    }

    renderNoteList() {
        const list = document.getElementById('noteList');
        list.innerHTML = this.notes.map(note => 
            `<div class="note-item ${this.currentNote === note ? 'active' : ''}" data-title="${note}">
                ${note}
            </div>`
        ).join('');

        list.querySelectorAll('.note-item').forEach(item => {
            item.addEventListener('click', () => this.openNote(item.dataset.title));
        });
    }

    async openNote(title) {
        const res = await fetch(`/api/note?title=${encodeURIComponent(title)}`);
        const data = await res.json();
        if (data.content !== undefined) {
            this.currentNote = title;
            document.getElementById('noteTitle').value = title;
            document.getElementById('editor').value = data.content;
            this.updatePreview();
            this.renderNoteList();
            this.loadBacklinks(title);
        }
    }

    newNote() {
        this.currentNote = null;
        document.getElementById('noteTitle').value = '';
        document.getElementById('editor').value = '';
        document.getElementById('preview').innerHTML = '';
        document.getElementById('backlinksList').innerHTML = '';
        this.renderNoteList();
    }

    async saveNote() {
        const title = document.getElementById('noteTitle').value.trim();
        const content = document.getElementById('editor').value;

        if (!title) {
            alert('请输入笔记标题');
            return;
        }

        await fetch('/api/note', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title, content })
        });

        if (!this.notes.includes(title)) {
            this.notes.push(title);
        }
        this.notes.sort();
        this.currentNote = title;
        this.renderNoteList();
        this.loadBacklinks(title);
        await this.loadTags();
        this.updateStats();
    }

    async deleteNote() {
        if (!this.currentNote) return;
        if (!confirm(`确定删除笔记 "${this.currentNote}"？`)) return;

        await fetch('/api/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: this.currentNote })
        });

        this.notes = this.notes.filter(n => n !== this.currentNote);
        this.newNote();
        await this.loadTags();
        this.updateStats();
    }

    async loadBacklinks(title) {
        const res = await fetch(`/api/backlinks?title=${encodeURIComponent(title)}`);
        const data = await res.json();
        const list = document.getElementById('backlinksList');
        if (data.backlinks.length === 0) {
            list.innerHTML = '<span style="color:#a0a0a0">无</span>';
        } else {
            list.innerHTML = data.backlinks.map(link => 
                `<a class="wikilink" data-title="${link}">${link}</a>`
            ).join(', ');
        }

        list.querySelectorAll('.wikilink').forEach(a => {
            a.addEventListener('click', () => this.openNote(a.dataset.title));
        });
    }

    updatePreview() {
        const content = document.getElementById('editor').value;
        const preview = document.getElementById('preview');
        let html = this.parseMarkdown(content);
        preview.innerHTML = html;
    }

    parseMarkdown(text) {
        text = text.replace(/\[\[([^\]]+)\]\]/g, '<a class="wikilink" data-title="$1">$1</a>');
        text = text.replace(/#(\w+)/g, '<span class="tag-item">#$1</span>');
        text = text.replace(/^### (.+)$/gm, '<h3>$1</h3>');
        text = text.replace(/^## (.+)$/gm, '<h2>$1</h2>');
        text = text.replace(/^# (.+)$/gm, '<h1>$1</h1>');
        text = text.replace(/`([^`]+)`/g, '<code>$1</code>');
        text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
        text = text.replace(/^\- (.+)$/gm, '<li>$1</li>');
        text = text.replace(/(<li>.+<\/li>)/gs, '<ul>$1</ul>');
        text = text.replace(/\n\n/g, '</p><p>');
        text = text.replace(/\n/g, '<br>');
        return '<p>' + text + '</p>';
    }

    async loadTags() {
        const res = await fetch('/api/tags');
        const data = await res.json();
        this.tags = data.tags;
        this.renderTagCloud();
    }

    renderTagCloud() {
        const cloud = document.getElementById('tagCloud');
        const maxCount = Math.max(...Object.values(this.tags), 1);
        cloud.innerHTML = Object.entries(this.tags)
            .sort((a, b) => b[1] - a[1])
            .map(([tag, count]) => {
                const size = 0.7 + (count / maxCount) * 0.5;
                return `<span class="tag-item" style="font-size: ${size}rem">#${tag}</span>`;
            }).join('');
    }

    async search(query) {
        const resultsDiv = document.getElementById('searchResults');
        if (!query.trim()) {
            resultsDiv.innerHTML = '';
            resultsDiv.classList.remove('active');
            return;
        }

        const localResults = this.notes.filter(n => 
            n.toLowerCase().includes(query.toLowerCase())
        );

        const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
        const data = await res.json();

        let html = '';
        
        localResults.forEach(title => {
            if (!data.results.find(r => r.title === title)) {
                html += `<div class="search-result-item" data-title="${title}">
                    <h4>${title}</h4>
                    <p>点击打开笔记</p>
                </div>`;
            }
        });

        data.results.forEach(r => {
            html += `<div class="search-result-item" data-title="${r.title}">
                <h4>${r.title_snippet || r.title}</h4>
                <p>${r.content_snippet}</p>
            </div>`;
        });

        if (!html) {
            html = '<div class="search-result-item"><p>未找到结果</p></div>';
        }

        resultsDiv.innerHTML = html;
        resultsDiv.classList.add('active');

        resultsDiv.querySelectorAll('.search-result-item').forEach(item => {
            item.addEventListener('click', () => {
                this.openNote(item.dataset.title);
                resultsDiv.classList.remove('active');
            });
        });
    }

    toggleGraph() {
        this.showingGraph = !this.showingGraph;
        document.getElementById('editorPanel').classList.toggle('hidden', this.showingGraph);
        document.getElementById('graphPanel').classList.toggle('hidden', !this.showingGraph);
        if (this.showingGraph) {
            this.loadGraph();
        }
    }

    async loadGraph() {
        const res = await fetch('/api/graph');
        const data = await res.json();
        this.renderGraph(data.nodes, data.edges);
    }

    renderGraph(nodes, edges) {
        const canvas = document.getElementById('graphCanvas');
        const ctx = canvas.getContext('2d');
        canvas.width = canvas.offsetWidth;
        canvas.height = canvas.offsetHeight;

        const nodeMap = {};
        nodes.forEach((node, i) => {
            const angle = (i / nodes.length) * Math.PI * 2;
            const radius = Math.min(canvas.width, canvas.height) * 0.3;
            nodeMap[node.id] = {
                x: canvas.width / 2 + Math.cos(angle) * radius,
                y: canvas.height / 2 + Math.sin(angle) * radius,
                vx: 0,
                vy: 0,
                ...node
            };
        });

        for (let tick = 0; tick < 200; tick++) {
            Object.values(nodeMap).forEach(node => {
                Object.values(nodeMap).forEach(other => {
                    if (node !== other) {
                        const dx = node.x - other.x;
                        const dy = node.y - other.y;
                        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
                        const force = 2000 / (dist * dist);
                        node.vx += (dx / dist) * force;
                        node.vy += (dy / dist) * force;
                    }
                });
            });

            edges.forEach(edge => {
                const source = nodeMap[edge.source];
                const target = nodeMap[edge.target];
                if (source && target) {
                    const dx = target.x - source.x;
                    const dy = target.y - source.y;
                    const dist = Math.sqrt(dx * dx + dy * dy) || 1;
                    const force = (dist - 100) * 0.01;
                    source.vx += (dx / dist) * force;
                    source.vy += (dy / dist) * force;
                    target.vx -= (dx / dist) * force;
                    target.vy -= (dy / dist) * force;
                }
            });

            Object.values(nodeMap).forEach(node => {
                node.vx *= 0.9;
                node.vy *= 0.9;
                node.x += node.vx;
                node.y += node.vy;
                node.x = Math.max(30, Math.min(canvas.width - 30, node.x));
                node.y = Math.max(30, Math.min(canvas.height - 30, node.y));
            });
        }

        ctx.clearRect(0, 0, canvas.width, canvas.height);

        ctx.strokeStyle = '#533483';
        ctx.lineWidth = 2;
        edges.forEach(edge => {
            const source = nodeMap[edge.source];
            const target = nodeMap[edge.target];
            if (source && target) {
                ctx.beginPath();
                ctx.moveTo(source.x, source.y);
                ctx.lineTo(target.x, target.y);
                ctx.stroke();
            }
        });

        Object.values(nodeMap).forEach(node => {
            ctx.beginPath();
            ctx.arc(node.x, node.y, 20, 0, Math.PI * 2);
            ctx.fillStyle = node.id === this.currentNote ? '#e94560' : '#0f3460';
            ctx.fill();
            ctx.strokeStyle = '#eaeaea';
            ctx.lineWidth = 2;
            ctx.stroke();

            ctx.fillStyle = '#eaeaea';
            ctx.font = '12px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(node.label.substring(0, 8), node.x, node.y + 35);
        });
    }

    async createFromTemplate(templateName) {
        const now = new Date();
        let title, content;

        if (templateName === 'diary') {
            title = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} 日记`;
            content = `# ${title}

## 今日心情
#心情

## 今日待办
- [ ] 
- [ ] 

## 今日总结

## 明日计划
`;
        } else if (templateName === 'project') {
            title = `新项目 ${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}`;
            content = `# ${title}

## 项目描述

## 目标
- 
- 

## 进度
- [ ] 初始化
- [ ] 开发中
- [ ] 完成

## 相关笔记
[[笔记名]]

## 标签
#项目
`;
        }

        document.getElementById('noteTitle').value = title;
        document.getElementById('editor').value = content;
        this.updatePreview();
    }

    async showHistory() {
        if (!this.currentNote) return;

        const res = await fetch(`/api/backups?title=${encodeURIComponent(this.currentNote)}`);
        const data = await res.json();

        const list = document.getElementById('historyList');
        if (data.backups.length === 0) {
            list.innerHTML = '<p>暂无历史版本</p>';
        } else {
            list.innerHTML = data.backups.map((backup, i) => {
                const match = backup.match(/_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
                const dateStr = match ? 
                    `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}` : 
                    backup;
                return `<div class="history-item" data-backup="${backup}">
                    <span>版本 ${data.backups.length - i}</span>
                    <span class="history-date">${dateStr}</span>
                </div>`;
            }).join('');

            list.querySelectorAll('.history-item').forEach(item => {
                item.addEventListener('click', async () => {
                    const res = await fetch('/api/backup', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ title: this.currentNote, backup: item.dataset.backup })
                    });
                    const data = await res.json();
                    if (data.content !== undefined) {
                        document.getElementById('editor').value = data.content;
                        this.updatePreview();
                        this.hideHistory();
                    }
                });
            });
        }

        document.getElementById('historyModal').classList.remove('hidden');
    }

    hideHistory() {
        document.getElementById('historyModal').classList.add('hidden');
    }

    startPolling() {
        setInterval(async () => {
            const res = await fetch('/api/poll');
            const data = await res.json();
            if (data.changed.length > 0) {
                await this.loadNotes();
                await this.loadTags();
                if (this.currentNote && data.changed.includes(this.currentNote)) {
                    const noteRes = await fetch(`/api/note?title=${encodeURIComponent(this.currentNote)}`);
                    const noteData = await noteRes.json();
                    if (noteData.content !== undefined) {
                        document.getElementById('editor').value = noteData.content;
                        this.updatePreview();
                    }
                }
            }
        }, 5000);
    }

    startAutoSave() {
        setInterval(() => {
            if (this.currentNote && document.getElementById('editor').value) {
                this.saveNote();
            }
        }, 60000);
    }

    updateStats() {
        document.getElementById('noteCount').textContent = this.notes.length;
        document.getElementById('tagCount').textContent = Object.keys(this.tags).length;
        let linkCount = 0;
        this.notes.forEach(note => {
            const content = document.getElementById('editor').value;
            const matches = content.match(/\[\[([^\]]+)\]\]/g);
            if (matches) linkCount += matches.length;
        });
        document.getElementById('linkCount').textContent = linkCount;
    }
}

document.addEventListener('DOMContentLoaded', () => {
    new KnowledgeBase();
});
