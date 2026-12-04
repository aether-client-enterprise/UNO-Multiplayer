/* engine.js — baralho, regras oficiais do UNO, IA dos bots e máquina de estados */
/* linguagem: JavaScript, arquivo: js/engine.js, runtime: navegador
   host-autoritativo: o estado só roda aqui no dono da sala (ou local vs bots) */

(function (global) {
  "use strict";

  const COLORS = ["red", "yellow", "green", "blue"];
  const COLOR_PT = { red: "vermelho", yellow: "amarelo", green: "verde", blue: "azul" };
  const TARGET = 500;  const MAX_PLAYERS = 4;

  let idc = 0;
  function mk(color, kind, value) {
    return { id: "k" + (idc++), color: color, kind: kind, value: value === undefined ? null : value };
  }

  function buildDeck() {
    const d = [];
    for (const c of COLORS) {
      d.push(mk(c, "number", 0));
      for (let n = 1; n <= 9; n++) { d.push(mk(c, "number", n)); d.push(mk(c, "number", n)); }
      for (let i = 0; i < 2; i++) {
        d.push(mk(c, "skip"));
        d.push(mk(c, "reverse"));
        d.push(mk(c, "draw2"));
      }
    }
    for (let i = 0; i < 4; i++) { d.push(mk("wild", "wild")); d.push(mk("wild", "wild4")); }
    return d; // 108 cartas
  }

  function shuffle(a) {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function hasColor(hand, color) {
    for (const c of hand) if (c.color === color) return true;
    return false;
  }

  /* uma carta é jogável contra o topo + cor atual + restante da mão */
  function isPlayable(card, top, curColor, hand) {
    if (card.kind === "wild") return true;
    if (card.kind === "wild4") {
      // oficial: só se você não tiver nenhuma carta da cor atual
      const others = hand.filter(c => c.id !== card.id);
      return !hasColor(others, curColor);
    }
    if (card.color === curColor) return true;
    // casa por símbolo/número com o topo
    if (top.kind === "number" && card.kind === "number" && card.value === top.value) return true;
    if (card.kind !== "number" && card.kind === top.kind) return true;
    return false;
  }

  function cardPoints(card) {
    if (card.kind === "number") return card.value;
    if (card.kind === "wild" || card.kind === "wild4") return 50;
    return 20;
  }

  function cardLabel(card) {
    if (card.kind === "number") return String(card.value);
    if (card.kind === "skip") return "bloqueio";
    if (card.kind === "reverse") return "inversão";
    if (card.kind === "draw2") return "+2";
    if (card.kind === "wild") return "curinga";
    return "+4";
  }

  /* ---------------- IA ---------------- */
  function botChooseColor(hand) {
    const count = { red: 0, yellow: 0, green: 0, blue: 0 };
    for (const c of hand) if (count[c.color] !== undefined) count[c.color]++;
    let best = COLORS[Math.floor(Math.random() * 4)];
    let n = -1;
    for (const col of COLORS) if (count[col] > n) { n = count[col]; best = col; }
    return best;
  }

  function botPick(hand, top, curColor) {
    const playable = hand.filter(c => isPlayable(c, top, curColor, hand));
    if (!playable.length) return null;

    const handAfter = c => hand.filter(x => x.id !== c.id);
    const colorCount = col => hand.filter(x => x.color === col).length;

    let best = null, bestScore = -Infinity;
    for (const c of playable) {
      let s = 0;
      const rest = handAfter(c);

      if (c.kind === "number") {
        // mantém a cor que domina a mão
        const own = colorCount(c.color);
        s += c.color === curColor ? 4 : 2;
        s += own * 1.5;
        if (rest.length && rest.every(x => x.color === c.color)) s += 8; // segue no mono
        if (c.value >= 7) s += 1;
      } else if (c.kind === "skip" || c.kind === "reverse" || c.kind === "draw2") {
        s += c.color === curColor ? 5 : 2.5;
        s += colorCount(c.color) * 1.2;
        if (c.kind === "draw2" && rest.length) s += 2; // bate +2 antes de largar
      } else if (c.kind === "wild") {
        s += rest.length <= 3 ? 5 : -2.5; // guarda curinga pra emergência
        if (!rest.length) s += 100;
      } else if (c.kind === "wild4") {
        s += rest.length <= 2 ? 6 : -4;
        if (!rest.length) s += 100;
      }
      if (rest.length === 1) s += 40; // prefere chegar a 1 carta agora
      if (!rest.length) s += 1000;
      if (s > bestScore) { bestScore = s; best = c; }
    }
    return best;
  }

  /* ---------------- estado ---------------- */
  const Game = {
    mode: null,        // 'local' | 'host'
    mySeat: 0,
    state: null,
    emit: null,        // chamado a cada mutação (render local + broadcast)
    timers: [],

    /* ---------- novo: timer de 10s por turno ---------- */
    gameTimer: null,
    gameStartTime: null,
    gameRemaining: null,   // ms restantes quando o relógio é pausado entre rodadas
    GAME_TIME_MS: 5 * 60 * 1000,  // 5 minutos
    turnTimer: null,
    TURN_LIMIT_MS: 10000,  // 10 segundos

    /* ---------- ciclo de sala ---------- */
    startLobby(mode, hostName, avatar) {
      this.mode = mode;
      this.mySeat = 0;
      this.clearTimers();
      this.clearGameTimer();
      this.state = {
        mode: mode,
        phase: "lobby",
        players: [{
          id: "p0", name: hostName || "Jogador", bot: false, connected: true,
          hand: [], score: 0, uno: false, declaredUno: false,
          ready: false, av: avatar || "av-red"
        }],
        turn: 0, dir: 1, round: 1,
        color: null, top: null, topRot: 0,
        draw: [], discard: [],
        drawnThisTurn: false,
        turnStartedAt: null,  // início do turno atual (contagem de 10s)
        turnLimit: this.TURN_LIMIT_MS,
        graces: {},           // seat -> {until, timer, failMsg} (mais de um UNO pendente por vez)
        log: [], last: null,  // last: {kind, text}
        winner: null, roundPts: null
      };
      if (mode === "local") {
        for (let i = 0; i < 3; i++) this.addBot();
      }
      this.fire();
    },

    addBot() {
      const s = this.state;
      if (s.phase !== "lobby" || s.players.length >= MAX_PLAYERS) return;
      const names = ["Lia", "Davi", "Maya", "Rui", "Nina", "Caio"];
      const used = s.players.map(p => p.name);
      const name = names.find(n => !used.includes(n)) || "Bot " + s.players.length;
      const colors = ["av-yellow", "av-green", "av-blue", "av-red"];
      s.players.push({
        id: "p" + s.players.length, name, bot: true, connected: true,
        hand: [], score: 0, uno: false, declaredUno: false,
        ready: true, av: colors[s.players.length % colors.length]
      });
      this.log(name + " entrou (bot)", "good");
      this.fire();
    },

    delBot() {
      const s = this.state;
      if (s.phase !== "lobby" || s.players.length <= 2) return;
      for (let i = s.players.length - 1; i >= 1; i--) {
        if (s.players[i].bot) { this.log(s.players[i].name + " saiu", null); s.players.splice(i, 1); break; }
      }
      this.fire();
    },

    removePlayer(idx) {
      const s = this.state;
      if (!s || idx < 0 || idx >= s.players.length) return;
      const wasTurn = s.turn === idx;
      const leaving = s.players[idx].name;
      // janelas de UNO abertas: descarta a de quem saiu e reajusta as demais
      if (s.graces) {
        const old = s.graces;
        s.graces = {};
        for (const k in old) {
          const seat = Number(k);
          const g = old[k];
          if (seat === idx) { clearTimeout(g.timer); continue; }
          g.seat = seat > idx ? seat - 1 : seat;
          s.graces[g.seat] = g;
        }
      }
      s.players.splice(idx, 1);
      this.log(leaving + " saiu da mesa", "bad");
      if (s.players.length < 2) {
        this.clearTimers();
        this.clearGameTimer();
        s.phase = "lobby";
        s.turn = 0;
        s.winner = null;
        s.roundPts = null;
        s.drawnThisTurn = false;
        s.turnStartedAt = null;
        for (const p of s.players) p.ready = false;
        this.fire();
        return;
      }
      if (s.phase === "playing") {
        if (idx < s.turn) s.turn -= 1;
        else if (wasTurn) {
          if (s.dir === -1) {
            s.turn -= 1;
            if (s.turn < 0) s.turn = s.players.length - 1;
          } else if (s.turn >= s.players.length) {
            s.turn = 0; // era o último da volta
          }
          s.drawnThisTurn = false;
        }
        this.startTurnTimer();
        this.scheduleBot();
      } else if (s.phase === "roundover" || s.phase === "matchover") {
        if (idx < s.turn) s.turn = Math.max(0, s.turn - 1);
        if (s.winner === idx) s.winner = 0; // anfitrião assume o papel de "próxima rodada"
        else if (s.winner !== null && s.winner > idx) s.winner -= 1;
        // consenso de revanche: quem saiu não pode mais confirmar; todos recomeçam
        for (const p of s.players) p.ready = false;
      }
      this.fire();
    },

    clearTurnTimer() {
      if (this.turnTimer) clearTimeout(this.turnTimer);
      this.turnTimer = null;
    },

    startTurnTimer() {
      const s = this.state;
      this.clearTurnTimer();
      if (!s || s.phase !== "playing" || s.turn === null) return;
      const seat = s.turn;
      s.turnStartedAt = Date.now();
      s.turnLimit = this.TURN_LIMIT_MS;
      this.turnTimer = setTimeout(() => {
        if (this.state !== s) return;
        if (s.phase !== "playing" || s.turn !== seat) return;
        this.autoPlay(seat);
      }, this.TURN_LIMIT_MS);
    },

    /* o jogador demorou mais de 10s: joga a melhor carta ou compra e passa */
    autoPlay(seat) {
      const s = this.state;
      if (!s || s.phase !== "playing" || s.turn !== seat) return;
      const p = s.players[seat];
      if (!p) return;
      const pick = botPick(p.hand, s.top, s.color);
      if (pick) {
        const color = (pick.kind === "wild" || pick.kind === "wild4") ? botChooseColor(p.hand) : null;
        this.act(seat, { k: "play", id: pick.id, color: color });
      } else {
        this.act(seat, { k: "draw" }); // compra e passa automaticamente
      }
    },

    /* ---------- rodada ---------- */
    startRound() {
      const s = this.state;
      this.clearTimers();
      s.phase = "playing";
      // relógio de 5 min da partida: continua de onde parou entre rodadas
      if (!this.gameTimer) this.startGameTimer();
      s.dir = 1;
      s.color = null;
      s.top = null;
      s.drawnThisTurn = false;
      s.graces = {};
      s.winner = null;
      s.roundPts = null;
      s.draw = shuffle(buildDeck());
      s.discard = [];
      for (const p of s.players) {
        p.hand = [];
        p.uno = false;
        p.declaredUno = false;
        p.ready = false;
      }
      for (let i = 0; i < 7; i++) {
        for (const p of s.players) p.hand.push(s.draw.pop());
      }
      // primeira carta: sem curinga — as sorteadas voltam pro baralho (senão somem: 107 cartas)
      let first;
      const bounced = [];
      do {
        first = s.draw.pop();
        if (first.kind === "wild" || first.kind === "wild4") bounced.push(first);
      } while (first.kind === "wild" || first.kind === "wild4");
      if (bounced.length) s.draw = shuffle(s.draw.concat(bounced));
      s.discard.push(first);
      s.top = first;
      s.color = first.color;
      s.topRot = Math.round(Math.random() * 24 - 12);
      s.turn = Math.floor(Math.random() * s.players.length);

      // a primeira carta também vale como jogada: aplica bloqueio, inversão e +2
      const starter = s.turn;
      if (first.kind === "skip") {
        s.turn = this.seatAt(starter, 1);
        this.log(s.players[starter].name + " foi bloqueado(a) pela primeira carta", "bad");
      } else if (first.kind === "reverse") {
        s.dir = -1;
        if (s.players.length === 2) {
          s.turn = this.seatAt(starter, 1);
          this.log("inversão: " + s.players[starter].name + " foi pulado(a) na primeira carta", "bad");
        } else {
          this.log("sentido invertido pela primeira carta", null);
        }
      } else if (first.kind === "draw2") {
        this.give(starter, 2);
        s.turn = this.seatAt(starter, 1);
        this.log(s.players[starter].name + " comprou 2 na primeira carta e perdeu a vez", "bad");
      }

      s.last = { kind: "start", text: "rodada " + s.round + " começou" };
      this.log("rodada " + s.round + " — boa sorte!", "good");
      this.startTurnTimer();
      this.fire();
      this.scheduleBot();
    },

    /* todos os humanos prontos (bots não contam) */
    allHumansReady(ignoreHost) {
      const s = this.state;
      if (!s) return false;
      const humans = s.players.filter((p, i) => !p.bot && !(ignoreHost && i === 0));
      return humans.every(p => p.ready);
    },

    startNewMatch() {
      const s = this.state;
      if (!s) return;
      this.clearTimers();
      this.clearGameTimer();
      s.round = 1;
      for (const p of s.players) {
        p.score = 0;
        p.ready = false;
        p.uno = false;
        p.declaredUno = false;
        p.hand = [];
      }
      this.startRound();
    },

    act(seat, a) {
      const s = this.state;
      if (!s || !a || typeof a.k !== "string") return;

      // pronto na sala (convidado) — o anfitrião começa quando todos estiverem prontos
      if (a.k === "ready") {
        if (s.phase !== "lobby") return;
        const p = s.players[seat];
        if (!p || p.bot) return;
        p.ready = typeof a.on === "boolean" ? a.on : !p.ready;
        this.log(p.name + (p.ready ? " está pronto" : " cancelou o pronto"), p.ready ? "good" : null);
        this.fire();
        return;
      }

      if (a.k === "start") {
        if (s.phase !== "lobby" || seat !== 0 || s.players.length < 2) return;
        const local = this.mode === "local" || s.mode === "local";
        if (!local && !this.allHumansReady(true)) {
          const pend = s.players.filter((p, i) => i > 0 && !p.bot && !p.ready).map(p => p.name);
          this.log("aguardando " + pend.join(", ") + (pend.length === 1 ? " ficar pronto" : " ficarem prontos"), null);
          this.fire();
          return;
        }
        s.players[0].ready = true; // apertar começar também é o consentimento do anfitrião
        this.startNewMatch();
        return;
      }

      if (a.k === "bot" && seat === 0 && s.phase === "lobby") return this.addBot();
      if (a.k === "botDel" && seat === 0 && s.phase === "lobby") return this.delBot();

      if (a.k === "nextRound") {
        // o vencedor da rodada ou o anfitrião (seat 0) avança — bots não apertam botão
        if (s.phase === "roundover" && (seat === 0 || seat === s.winner)) this.startRoundNext();
        return;
      }

      if (a.k === "rematch") {
        // revanche online: cada humano confirma; a partida começa quando todos confirmam
        if (s.phase !== "matchover") return;
        const p = s.players[seat];
        if (!p || p.bot) return;
        p.ready = true;
        if (this.allHumansReady()) {
          this.startNewMatch();
        } else {
          const humans = s.players.filter(x => !x.bot);
          const prontos = humans.filter(x => x.ready).length;
          this.log("revanche " + prontos + "/" + humans.length + " — falta " +
            humans.filter(x => !x.ready).map(x => x.name).join(", "), null);
          this.fire();
        }
        return;
      }

      if (a.k === "backToLobby") {
        if (s.phase === "matchover" && seat === 0) this.backToLobby();
        return;
      }

      // UNO pode ser declarado fora da própria vez (a janela de carência continua)
      if (a.k === "uno") {
        if (s.phase !== "playing") return;
        return this.declareUno(seat);
      }

      if (s.phase !== "playing" || seat !== s.turn) return;

      if (a.k === "play") return this.playCard(seat, a.id, a.color);
      if (a.k === "draw") return this.drawCard(seat);
    },

    startRoundNext() {
      this.state.round += 1;
      this.startRound();
    },

    /* volta ao lobby da sala (mantém jogadores, zera placar e cartas) */
    backToLobby() {
      const s = this.state;
      if (!s) return;
      this.clearTimers();
      this.clearGameTimer();
      s.phase = "lobby";
      s.round = 1;
      s.turn = 0;
      s.dir = 1;
      s.color = null;
      s.top = null;
      s.draw = [];
      s.discard = [];
      s.drawnThisTurn = false;
      s.turnStartedAt = null;
      s.graces = {};
      s.winner = null;
      s.roundPts = null;
      s.last = null;
      s.log = [];
      for (const p of s.players) {
        p.hand = [];
        p.score = 0;
        p.uno = false;
        p.declaredUno = false;
        p.ready = false;
      }
      this.log("de volta à sala — preparem-se!", "good");
      this.fire();
    },

    playCard(seat, cardId, chosenColor) {
      const s = this.state;
      const p = s.players[seat];
      const idx = p.hand.findIndex(c => c.id === cardId);
      if (idx < 0) return this.reject(seat);
      const card = p.hand[idx];
      if (!isPlayable(card, s.top, s.color, p.hand)) return this.reject(seat);

      // curinga exige cor válida
      const wild = card.kind === "wild" || card.kind === "wild4";
      if (wild && COLORS.indexOf(chosenColor) < 0) return this.reject(seat);

      p.hand.splice(idx, 1);
      s.discard.push(card);
      s.top = card;
      s.topRot = Math.round(Math.random() * 24 - 12);
      s.color = wild ? chosenColor : card.color;
      s.drawnThisTurn = false;

      const who = p.name;
      const label = cardLabel(card);
      let kind = "play";
      this.log(who + " jogou " + (wild ? label + " (" + COLOR_PT[s.color] + ")" : label), "good");

      let advance = 1;
      const n = s.players.length;

      if (card.kind === "skip") {
        kind = "skip";
        advance = 2;
        this.log(s.players[this.seatAt(seat, 1)].name + " foi bloqueado(a)", "bad");
      } else if (card.kind === "reverse") {
        kind = "reverse";
        s.dir *= -1;
        if (n === 2) { advance = 2; this.log("inversão: " + s.players[this.seatAt(seat, 1)].name + " foi pulado(a)", "bad"); }
        else this.log("sentido invertido!", null);
      } else if (card.kind === "draw2") {
        kind = "penalty";
        advance = 2;
        const victim = this.seatAt(seat, 1);
        this.give(victim, 2);
        this.log(s.players[victim].name + " comprou 2 e perdeu a vez", "bad");
      } else if (card.kind === "wild4") {
        kind = "penalty";
        advance = 2;
        const victim = this.seatAt(seat, 1);
        this.give(victim, 4);
        this.log(s.players[victim].name + " comprou 4 e perdeu a vez", "bad");
      } else if (wild) {
        kind = "wild";
        this.log("cor definida: " + COLOR_PT[s.color], null);
      }

      s.last = { kind: kind, text: this.eventText(kind, who) };

      // UNO — só vale com exatamente 1 carta, na janela aberta depois da jogada
      if (p.hand.length === 1) {
        p.uno = false;
        if (p.bot) {
          if (Math.random() < 0.9) {
            p.uno = true;
            this.log(who + " falou UNO!", "good");
          } else {
            this.setGrace(seat, 2200, who + " esqueceu de falar UNO");
          }
        } else {
          this.setGrace(seat, 5000, null); // janela pra apertar o botão
        }
      } else {
        p.uno = false;
        p.declaredUno = false;
      }

      // fim de rodada
      if (p.hand.length === 0) return this.endRound(seat, card);

      this.turnAdvance(advance);
      this.fire();
      this.scheduleBot();
    },

    drawCard(seat) {
      const s = this.state;
      if (s.phase !== "playing" || s.turn !== seat) return this.reject(seat);
      if (s.drawnThisTurn) return this.reject(seat);
      const p = s.players[seat];
      const card = this.takeOne();
      if (!card) {
        // baralho e descarte esgotados: não há o que comprar, passa a vez
        s.drawnThisTurn = false;
        s.last = { kind: "pass", text: p.name + " não tinha carta para comprar" };
        this.log(p.name + " não tinha carta para comprar — vez passada", null);
        this.turnAdvance(1);
        this.fire();
        this.scheduleBot();
        return;
      }
      p.hand.push(card);
      s.drawnThisTurn = false;
      s.last = { kind: "draw", text: p.name + " comprou e passou" };
      this.log(p.name + " comprou uma carta e passou a vez", null);
      p.uno = false;
      p.declaredUno = false;
      this.turnAdvance(1); // comprou: passa automaticamente (sem chance de jogar a comprada)
      this.fire();
      this.scheduleBot();
    },

    declareUno(seat) {
      const s = this.state;
      if (!s || s.phase !== "playing") return;
      const p = s.players[seat];
      if (!p) return;
      // gritar UNO só vale com exatamente 1 carta na mão
      if (p.hand.length !== 1) return this.reject(seat);
      if (p.uno) return; // já falou UNO nesta rodada
      const g = s.graces && s.graces[seat];
      if (g) {
        // chegou a tempo: cancela a penalidade pendente
        clearTimeout(g.timer);
        delete s.graces[seat];
      }
      p.uno = true;
      p.declaredUno = false;
      this.log(p.name + " falou UNO!", "good");
      Sfx.uno();
      this.fire();
    },

    /* ---------- auxiliares de estado ---------- */
    seatAt(seat, offset) {
      const n = this.state.players.length;
      return ((seat + offset * this.state.dir) % n + n) % n;
    },

    turnAdvance(steps) {
      const s = this.state;
      const n = s.players.length;
      s.turn = ((s.turn + steps * s.dir) % n + n) % n;
      s.drawnThisTurn = false;
      this.startTurnTimer(); // reinicia a contagem de 10s do próximo jogador
    },

    give(seat, count) {
      const s = this.state;
      // quem recebe carta deixa de estar a 1 carta: a janela de UNO não faz mais sentido
      if (s.graces && s.graces[seat]) {
        clearTimeout(s.graces[seat].timer);
        delete s.graces[seat];
      }
      for (let i = 0; i < count; i++) {
        const c = this.takeOne();
        if (c) s.players[seat].hand.push(c);
      }
      s.players[seat].uno = false;
      s.players[seat].declaredUno = false;
    },

    takeOne() {
      const s = this.state;
      if (!s.draw.length) {
        if (s.discard.length <= 1) return null;
        const top = s.discard.pop();
        s.draw = shuffle(s.discard);
        s.discard = [top];
      }
      return s.draw.pop();
    },

    setGrace(seat, ms, failMsg) {
      const s = this.state;
      if (!s.graces) s.graces = {};
      if (s.graces[seat]) clearTimeout(s.graces[seat].timer);
      const g = { seat: seat, until: Date.now() + ms, failMsg: failMsg, timer: null };
      g.timer = setTimeout(() => {
        const st = this.state;
        if (!st || st.phase !== "playing" || !st.graces || st.graces[seat] !== g) return;
        delete st.graces[seat];
        const p = st.players[seat];
        if (p && p.hand.length === 1) {
          this.give(seat, 2);
          this.log(p.name + " não falou UNO — comprou 2!", "bad");
          st.last = { kind: "penalty", text: p.name + " pegou +2" };
          Sfx.penalty();
        }
        this.fire();
      }, ms);
      s.graces[seat] = g;
    },

    endRound(seat, lastCard) {
      const s = this.state;
      this.clearTimers();
      this.pauseGameTimer();
      let pts = 0;
      for (const p of s.players) for (const c of p.hand) pts += cardPoints(c);
      s.players[seat].score += pts;
      s.winner = seat;
      s.roundPts = pts;
      s.phase = "roundover";
      s.last = { kind: "win", text: s.players[seat].name + " venceu a rodada" };
      this.log(s.players[seat].name + " venceu a rodada (+" + pts + " pts)", "good");

      if (s.players[seat].score >= TARGET) {
        this.clearGameTimer();
        s.phase = "matchover";
        this.log(s.players[seat].name + " venceu a partida!", "good");
        s.last = { kind: "match", text: s.players[seat].name + " venceu a partida" };
      }
      this.fire();
    },

    reject(seat) {
      if (this.state && this.state.players[seat] === undefined) return;
      // sinaliza pro cliente local (o som fica por conta da interface, sem tocar 2x)
      this.onReject && this.onReject(seat);
    },

    eventText(kind, who) {
      switch (kind) {
        case "skip": return who + " bloqueou!";
        case "reverse": return "sentido invertido!";
        case "penalty": return "carta de penalidade!";
        case "wild": return "curinga!";
        case "start": return "rodada começou";
        default: return who + " jogou";
      }
    },

    log(text, cls) {
      const s = this.state;
      if (!s) return;
      s.log.unshift({ t: text, c: cls || null, id: Math.random() });
      if (s.log.length > 30) s.log.pop();
    },

    /* ---------- bots ---------- */
    scheduleBot() {
      const s = this.state;
      if (!s || s.phase !== "playing") return;
      const p = s.players[s.turn];
      if (!p || !p.bot) return;
      const seat = s.turn;
      const delay = 750 + Math.random() * 700;
      const t = setTimeout(() => {
        if (this.state.phase !== "playing" || this.state.turn !== seat) return;
        this.botTurn(seat);
      }, delay);
      this.timers.push(t);
    },

    botTurn(seat) {
      const s = this.state;
      if (!s || s.phase !== "playing" || s.turn !== seat) return;
      const p = s.players[seat];
      const pick = botPick(p.hand, s.top, s.color);
      if (pick) {
        const color = (pick.kind === "wild" || pick.kind === "wild4") ? botChooseColor(p.hand) : null;
        this.act(seat, { k: "play", id: pick.id, color: color });
      } else {
        this.act(seat, { k: "draw" }); // compra e passa automaticamente
      }
    },

    clearTimers() {
      for (const t of this.timers) clearTimeout(t);
      this.timers = [];
      const s = this.state;
      if (s && s.graces) {
        for (const seat in s.graces) clearTimeout(s.graces[seat].timer);
        s.graces = {};
      }
      this.clearTurnTimer();
    },

    clearGameTimer() {
      if (this.gameTimer) clearTimeout(this.gameTimer);
      this.gameTimer = null;
      this.gameStartTime = null;
      this.gameRemaining = null;
    },

    gameTimeLeft() {
      if (this.gameStartTime) {
        return Math.max(0, (this.gameRemaining == null ? this.GAME_TIME_MS : this.gameRemaining) - (Date.now() - this.gameStartTime));
      }
      return this.gameRemaining == null ? null : this.gameRemaining;
    },

    pauseGameTimer() {
      if (!this.gameTimer) return;
      this.gameRemaining = this.gameTimeLeft();
      clearTimeout(this.gameTimer);
      this.gameTimer = null;
      this.gameStartTime = null;
    },

    startGameTimer() {
      const s = this.state;
      if (!s || s.phase !== "playing") return;
      if (this.gameRemaining == null) this.gameRemaining = this.GAME_TIME_MS;
      if (this.gameTimer) clearTimeout(this.gameTimer);
      this.gameStartTime = Date.now();
      this.gameTimer = setTimeout(() => {
        this.gameTimer = null;
        this.gameStartTime = null;
        this.endGameByTime();
      }, Math.max(0, this.gameRemaining));
    },

    endGameByTime() {
      const s = this.state;
      if (!s) return;
      this.clearGameTimer();
      let minCards = Infinity;
      for (const p of s.players) minCards = Math.min(minCards, p.hand.length);
      const leaders = s.players.filter(p => p.hand.length === minCards);
      this.clearTimers();
      s.phase = "matchover";
      s.roundPts = null;
      for (const p of s.players) p.ready = false;
      if (leaders.length === 1) {
        const winnerSeat = s.players.indexOf(leaders[0]);
        s.winner = winnerSeat;
        s.last = { kind: "match", text: leaders[0].name + " venceu por tempo! (menos cartas)" };
        this.log(leaders[0].name + " venceu por tempo! (menos cartas)", "good");
      } else {
        s.winner = null;
        const nomes = leaders.map(p => p.name).join(", ");
        s.last = { kind: "match", text: "Empate por tempo! " + nomes + " com " + minCards + " cartas." };
        this.log("Empate por tempo! " + nomes + " com " + minCards + " cartas.", "good");
      }
      this.fire();
    },
    /* ---------- máscara por espectador (não vaza mão dos outros) ---------- */
    mask(viewer) {
      const s = this.state;
      if (!s) return null;
      return {
        phase: s.phase,
        round: s.round,
        dir: s.dir,
        turn: s.turn,
        color: s.color,
        top: s.top,
        topRot: s.topRot,
        pile: s.draw.length,
        discardN: s.discard.length,
        drawnThisTurn: s.turn === viewer ? s.drawnThisTurn : false,
        timeLeft: this.gameTimeLeft(),
        turnLeft: (s.phase === "playing" && s.turnStartedAt)
          ? Math.max(0, this.TURN_LIMIT_MS - (Date.now() - s.turnStartedAt))
          : null,
        turnLimit: this.TURN_LIMIT_MS,
        grace: s.graces && s.graces[viewer]
          ? Math.max(0, s.graces[viewer].until - Date.now()) : null,
        winner: s.winner,
        roundPts: s.roundPts,
        target: TARGET,
        me: viewer,
        players: s.players.map((p, i) => ({
          i: i,
          name: p.name,
          bot: p.bot,
          connected: p.connected,
          score: p.score,
          uno: p.uno,
          ready: !!p.ready,
          av: p.av || null,
          hand: i === viewer ? p.hand : null,
          count: p.hand.length
        })),
        log: s.log.slice(0, 10),
        last: s.last
      };
    },

    fire() {
      if (this.emit) this.emit();
    }
  };

  global.UNO = {
    Game, COLORS, COLOR_PT, TARGET, MAX_PLAYERS,
    isPlayable, cardPoints, cardLabel, botChooseColor, shuffle, buildDeck
  };
})(window);
