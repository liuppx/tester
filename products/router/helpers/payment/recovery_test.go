package controller

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"os/exec"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/yeying-community/router/common/config"
	"github.com/yeying-community/router/internal/admin/model"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
)

func TestCashierRecovery(t *testing.T) {
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err = db.AutoMigrate(&model.TopupOrder{}, &model.UserBalanceLot{}, &model.UserBalanceLotTransaction{}); err != nil {
		t.Fatal(err)
	}
	model.DB = db
	router := gin.New()
	router.POST("/callback", ProcessNodePaymentWebhook)
	server := httptest.NewServer(router)
	defer server.Close()

	cmd := exec.Command("node", os.Getenv("CASHIER_NODE_FIXTURE"), server.URL+"/callback")
	cmd.Dir = os.Getenv("CASHIER_NODE_ROOT")
	cmd.Stderr = os.Stderr
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	pipe, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { input.Close(); cmd.Process.Kill(); cmd.Wait() }()
	decoder := json.NewDecoder(pipe)
	var fixture struct{ URL, Merchant, Secret, Trade string }
	if err = decoder.Decode(&fixture); err != nil {
		t.Fatal(err)
	}
	config.TopUpMode, config.TopUpNodeURL, config.TopUpNodeMerchantID, config.TopUpNodeMerchantSecret = config.TopUpModeNode, fixture.URL, fixture.Merchant, fixture.Secret

	create := func(id, trade string) {
		row := model.TopupOrder{Id: id, UserID: "test", ProviderName: model.NodePaymentProviderName(), ProviderOrderID: trade, TransactionID: "cashier-" + id,
			Status: model.TopupOrderStatusPending, Source: model.TopupOrderSourceTopUpAPI, BusinessType: model.TopupOrderBusinessBalance, Amount: 1, Currency: "CNY", Quota: 100, YYCVersion: 2, CreatedAt: time.Now().Unix()}
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	check := func(id, status string, credits int64) {
		row, err := model.GetTopupOrderByIDWithDB(db, id, "test")
		if err != nil || row.Status != status {
			t.Fatalf("%s: status=%s err=%v", id, row.Status, err)
		}
		var count int64
		if err := db.Model(&model.UserBalanceLotTransaction{}).Where("source_id = ? AND user_id = ?", id, "test").Count(&count).Error; err != nil || count != credits {
			t.Fatalf("%s: credits=%d err=%v", id, count, err)
		}
	}
	create("ord1", fixture.Trade)
	if _, err = model.RefreshTopupOrderStatusWithDB(db, "ord1", "test"); err == nil {
		t.Fatal("expected channel timeout")
	}
	check("ord1", model.TopupOrderStatusPending, 0)
	if err := db.Model(&model.TopupOrder{}).Where("id = ?", "ord1").UpdateColumn("node_check_until", time.Now().Unix()-1).Error; err != nil {
		t.Fatal(err)
	}
	if _, err = model.RefreshTopupOrderStatusWithDB(db, "ord1", "test"); err != nil {
		t.Fatal(err)
	}
	check("ord1", model.TopupOrderStatusFulfilled, 1)
	if _, err = fmt.Fprintln(input, "deliver"); err != nil {
		t.Fatal(err)
	}
	var refund struct{ Trade string }
	if err = decoder.Decode(&refund); err != nil {
		t.Fatal(err)
	}
	check("ord1", model.TopupOrderStatusFulfilled, 1)
	create("ord2", refund.Trade)
	if _, err = model.RefreshTopupOrderStatusWithDB(db, "ord2", "test"); model.TopupErrorCode(err) != model.TopupErrorPaymentRefundReview {
		t.Fatalf("expected refund review, got %v", err)
	}
	check("ord2", model.TopupOrderStatusPending, 0)
}
