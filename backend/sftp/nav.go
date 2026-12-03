package sftp

import (
	"context"
	"encoding/json"
)

// UserDirs 本地高频目录。
type UserDirs struct {
	Desktop   string `json:"desktop"`
	Downloads string `json:"downloads"`
	Documents string `json:"documents"`
}

// UserDirs 返回本地高频目录（Windows 经 Known Folders 查询真实路径，
// 兼容桌面重定向/OneDrive 接管；资源管理器看到的桌面在哪，这里就是哪）。
func (s *Service) UserDirs(ctx context.Context) (UserDirs, error) { return userDirs(), nil }

// RemoteHome 返回远端主目录（SFTP 登录默认工作目录，等价 Linux ~）。
func (s *Service) RemoteHome(ctx context.Context, sessionID string) (string, error) {
	sc, closeFn, err := s.sftpClient(sessionID)
	if err != nil {
		return "", err
	}
	defer closeFn()
	return sc.Getwd()
}

// LastDirs 两端最后所在目录（重启恢复，对齐资源管理器停在上次位置的惯例）。
type LastDirs struct {
	Local  string `json:"local"`
	Remote string `json:"remote"`
}

const lastDirsKey = "sftp_lastdirs"

func (s *Service) GetLastDirs(ctx context.Context) (LastDirs, error) { return s.lastDirs, nil }

func (s *Service) SaveLastDirs(ctx context.Context, in LastDirs) error {
	raw, err := json.Marshal(in)
	if err != nil {
		return err
	}
	if _, err := s.db.Exec(`INSERT INTO settings(key, value) VALUES(?, ?)
		 ON CONFLICT(key) DO UPDATE SET value=excluded.value`, lastDirsKey, string(raw)); err != nil {
		return err
	}
	s.lastDirs = in
	return nil
}

// hostTuple 按 sessionID 解析出 主机+端口+用户（端口空缺补默认 22）。
func (s *Service) hostTuple(sessionID string) (host, port, user string, ok bool) {
	if s.db == nil {
		return "", "", "", false
	}
	hostID := s.term.HostIDOf(sessionID)
	if hostID == 0 {
		return "", "", "", false
	}
	if err := s.db.QueryRow(`SELECT host, port, user FROM hosts WHERE id=?`, hostID).
		Scan(&host, &port, &user); err != nil {
		return "", "", "", false
	}
	if port == "" {
		port = "22"
	}
	return host, port, user, true
}

// recordRemoteDir 成功浏览目录后按 主机+端口+用户 记录最后所在目录（尽力而为，失败不影响导航）。
func (s *Service) recordRemoteDir(sessionID, path string) {
	host, port, user, ok := s.hostTuple(sessionID)
	if !ok {
		return
	}
	_, _ = s.db.Exec(`INSERT INTO sftp_last_dir(host, port, user, dir) VALUES(?,?,?,?)
		 ON CONFLICT(host, port, user) DO UPDATE SET dir=excluded.dir`, host, port, user, path)
}

// RemoteStartDir 返回远端初始目录：优先该主机上次所在目录（校验仍存在且为目录），
// 无记录或已失效则静默回退主目录。
func (s *Service) RemoteStartDir(ctx context.Context, sessionID string) (string, error) {
	sc, closeFn, err := s.sftpClient(sessionID)
	if err != nil {
		return "", err
	}
	defer closeFn()

	home, err := sc.Getwd()
	if err != nil {
		return "", err
	}
	host, port, user, ok := s.hostTuple(sessionID)
	if !ok {
		return home, nil
	}
	var last string
	if err := s.db.QueryRow(`SELECT dir FROM sftp_last_dir WHERE host=? AND port=? AND user=?`,
		host, port, user).Scan(&last); err != nil || last == "" {
		return home, nil
	}
	if fi, err := sc.Stat(last); err == nil && fi.IsDir() {
		return last, nil
	}
	return home, nil
}