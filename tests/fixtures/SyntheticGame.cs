// Synthetic TslGame.exe fixture used ONLY by tests/e2e-fixture.cjs.
// It renders a deterministic lobby -> queue -> plane -> in-game -> result loop
// so the real worker (GDI capture + Windows OCR + Win32 input) can be tested end-to-end.
// This is not a game and is never included in the packaged application.

using System;
using System.Drawing;
using System.Windows.Forms;

namespace SyntheticPubgFixture
{
    public class GameForm : Form
    {
        private enum Phase { Lobby, Queue, Plane, InGame, Result }

        private Phase phase = Phase.Lobby;
        private DateTime phaseStart = DateTime.UtcNow;
        private readonly Timer timer = new Timer();
        private readonly Rectangle startRect = new Rectangle(330, 430, 300, 96);
        private readonly Rectangle returnRect = new Rectangle(330, 456, 300, 96);
        private readonly Font titleFont = new Font("Microsoft YaHei UI", 46f, FontStyle.Bold, GraphicsUnit.Pixel);
        private readonly Font buttonFont = new Font("Microsoft YaHei UI", 38f, FontStyle.Bold, GraphicsUnit.Pixel);
        private readonly Font lineFont = new Font("Microsoft YaHei UI", 28f, FontStyle.Regular, GraphicsUnit.Pixel);

        public GameForm()
        {
            Text = "Synthetic PUBG Fixture";
            ClientSize = new Size(960, 600);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            KeyPreview = true;
            TopMost = true;
            DoubleBuffered = true;
            BackColor = Color.White;
            timer.Interval = 120;
            timer.Tick += TimerTick;
            timer.Start();
        }

        private void SetPhase(Phase next)
        {
            phase = next;
            phaseStart = DateTime.UtcNow;
            Invalidate();
            Update();
        }

        private void TimerTick(object sender, EventArgs e)
        {
            if (phase == Phase.Queue && (DateTime.UtcNow - phaseStart).TotalMilliseconds >= 3000)
            {
                SetPhase(Phase.Plane);
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;

            if (phase == Phase.Lobby)
            {
                g.Clear(Color.FromArgb(246, 247, 249));
                DrawText(g, "PUBG 大厅", 40, 34, 880, 60, titleFont, Color.FromArgb(32, 36, 42));
                DrawText(g, "准备就绪", 40, 110, 880, 46, lineFont, Color.FromArgb(86, 92, 100));
                DrawButton(g, startRect, "开始游戏");
            }
            else if (phase == Phase.Queue)
            {
                g.Clear(Color.FromArgb(238, 243, 248));
                DrawText(g, "正在匹配", 40, 210, 880, 100, titleFont, Color.FromArgb(28, 42, 58));
                DrawText(g, "取消匹配", 360, 360, 240, 54, lineFont, Color.FromArgb(110, 118, 128));
            }
            else if (phase == Phase.Plane)
            {
                g.Clear(Color.FromArgb(228, 238, 248));
                DrawText(g, "离开飞机", 40, 220, 880, 110, titleFont, Color.FromArgb(24, 36, 48));
                DrawText(g, "按 F 跳伞", 40, 360, 880, 56, lineFont, Color.FromArgb(72, 86, 100));
            }
            else if (phase == Phase.InGame)
            {
                g.Clear(Color.FromArgb(231, 239, 232));
                DrawText(g, "剩余 30 存活 29", 40, 36, 880, 64, lineFont, Color.FromArgb(24, 34, 28));
                DrawText(g, "对局进行中", 40, 240, 880, 90, titleFont, Color.FromArgb(30, 54, 40));
                DrawText(g, "保持移动", 40, 360, 880, 52, lineFont, Color.FromArgb(64, 88, 72));
            }
            else
            {
                g.Clear(Color.FromArgb(251, 247, 238));
                DrawText(g, "对局结算", 40, 28, 880, 76, titleFont, Color.FromArgb(48, 36, 24));
                DrawText(g, "获得 BP 320", 90, 122, 780, 46, lineFont, Color.FromArgb(38, 34, 28));
                DrawText(g, "通行证经验 1200", 90, 176, 780, 46, lineFont, Color.FromArgb(38, 34, 28));
                DrawText(g, "生存经验 800", 90, 230, 780, 46, lineFont, Color.FromArgb(38, 34, 28));
                DrawText(g, "击杀 2    伤害 185", 90, 284, 780, 46, lineFont, Color.FromArgb(38, 34, 28));
                DrawText(g, "当前等级 12", 90, 338, 780, 46, lineFont, Color.FromArgb(38, 34, 28));
                DrawButton(g, returnRect, "返回大厅");
            }
        }

        private void DrawText(Graphics g, string text, int x, int y, int w, int h, Font font, Color color)
        {
            TextRenderer.DrawText(g, text, font, new Rectangle(x, y, w, h), color,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPadding);
        }

        private void DrawButton(Graphics g, Rectangle rect, string label)
        {
            using (SolidBrush fill = new SolidBrush(Color.FromArgb(255, 253, 250)))
            using (Pen border = new Pen(Color.FromArgb(92, 76, 64), 3))
            {
                g.FillRectangle(fill, rect);
                g.DrawRectangle(border, rect);
            }
            DrawText(g, label, rect.X, rect.Y + 2, rect.Width, rect.Height, buttonFont, Color.FromArgb(36, 28, 22));
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            base.OnMouseDown(e);
            if (phase == Phase.Lobby && startRect.Contains(e.Location))
            {
                SetPhase(Phase.Queue);
            }
            else if (phase == Phase.Result && returnRect.Contains(e.Location))
            {
                SetPhase(Phase.Lobby);
            }
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            base.OnKeyDown(e);
            if (phase == Phase.Plane && e.KeyCode == Keys.F)
            {
                SetPhase(Phase.InGame);
            }
            else if (phase == Phase.InGame && e.KeyCode == Keys.Space)
            {
                SetPhase(Phase.Result);
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                timer.Dispose();
                titleFont.Dispose();
                buttonFont.Dispose();
                lineFont.Dispose();
            }
            base.Dispose(disposing);
        }

        [STAThread]
        public static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new GameForm());
        }
    }
}
