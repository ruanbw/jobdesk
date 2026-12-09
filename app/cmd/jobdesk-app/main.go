package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"jobdesk/internal/api"
	"jobdesk/internal/appcfg"
	"jobdesk/internal/config"
	"jobdesk/internal/greet"
	"jobdesk/internal/store"
)

func main() {
	port := flag.Int("port", 7382, "本机 API 监听端口")
	flag.Parse()

	cfg, err := config.Load(*port)
	if err != nil {
		log.Fatalf("加载配置失败: %v", err)
	}

	st, err := store.Open(cfg.DBPath)
	if err != nil {
		log.Fatalf("打开数据库失败: %v", err)
	}
	defer st.Close()

	if err := st.Prune(time.Now()); err != nil {
		log.Printf("清理旧数据失败: %v", err)
	}

	paths, err := appcfg.Resolve()
	if err != nil {
		log.Fatalf("准备配置目录失败: %v", err)
	}
	providers := appcfg.NewProviderStore(paths)
	providers.MigrateFromDB(st)

	apiToken, err := config.LoadOrCreateAPIToken(cfg.Dir)
	if err != nil {
		log.Fatalf("准备 API 连接令牌失败: %v", err)
	}

	addr := net.JoinHostPort("127.0.0.1", fmt.Sprintf("%d", cfg.Port))
	srv := &http.Server{
		Addr:              addr,
		Handler:           api.New(st, providers, greetFn(st, providers), api.WithAPIToken(apiToken)),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	go func() {
		stop := make(chan os.Signal, 1)
		signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
		<-stop
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := srv.Shutdown(ctx); err != nil {
			log.Printf("关闭服务失败: %v", err)
		}
	}()

	log.Printf("JobDesk 已启动")
	log.Printf("  API:   http://%s", addr)
	log.Printf("  DB:    %s", cfg.DBPath)

	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("HTTP 服务异常退出: %v", err)
	}
}

func greetFn(st *store.Store, providers *appcfg.ProviderStore) func(context.Context, store.Job) (greet.Result, error) {
	return func(ctx context.Context, job store.Job) (greet.Result, error) {
		return greet.Generate(ctx, st, providers, greet.Brief{
			Title:       job.Title,
			Company:     job.Company,
			Meta:        job.Meta,
			Tags:        job.Tags,
			Description: job.Description,
		})
	}
}
