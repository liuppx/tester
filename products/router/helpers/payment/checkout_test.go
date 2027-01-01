package controller

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/yeying-community/router/common/config"
	"github.com/yeying-community/router/common/ctxkey"
	"github.com/yeying-community/router/internal/admin/controller/flow"
	userapi "github.com/yeying-community/router/internal/admin/controller/user"
	"github.com/yeying-community/router/internal/admin/model"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

type checkoutFixture struct {
	t          *testing.T
	db, second *gorm.DB
	api        *gin.Engine
	url        string
}
type checkoutEvidence struct {
	Trade                                               string
	AuditRefund                                         string
	AuditCount                                          int
	AuditMatch                                          bool
	MerchantRows                                        int
	Creates, Count, Delivered, Queries, ProviderQueries int
	Requests                                            []struct {
		Body  map[string]any
		Nonce string
	}
}

func mustCheckout(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func newCheckoutFixture(t *testing.T) *checkoutFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	api := gin.New()
	api.POST("/callback", ProcessNodePaymentWebhook)
	api.POST("/orders", func(c *gin.Context) {
		c.Set(ctxkey.Id, c.GetHeader("Buyer"))
		c.Set(ctxkey.Username, "tester")
		userapi.CreateTopUpOrder(c)
	})
	server := httptest.NewServer(api)
	t.Cleanup(server.Close)
	cmd := exec.Command("node", os.Getenv("CASHIER_NODE_FIXTURE"), server.URL+"/callback")
	cmd.Dir = os.Getenv("CASHIER_NODE_ROOT")
	cmd.Stderr = os.Stderr
	out, err := cmd.StdoutPipe()
	mustCheckout(t, err)
	mustCheckout(t, cmd.Start())
	t.Cleanup(func() { cmd.Process.Kill(); cmd.Wait() })
	var f struct{ URL, Merchant, Secret string }
	mustCheckout(t, json.NewDecoder(out).Decode(&f))
	config.TopUpMode, config.TopUpNodeURL, config.TopUpNodeMerchantID, config.TopUpNodeMerchantSecret = config.TopUpModeNode, f.URL, f.Merchant, f.Secret
	config.ServerAddress = server.URL
	path := filepath.Join(t.TempDir(), "orders.db") + "?_busy_timeout=5000&_journal_mode=WAL&_txlock=immediate"
	open := func() *gorm.DB {
		db, err := gorm.Open(sqlite.Open(path), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent)})
		mustCheckout(t, err)
		conn, err := db.DB()
		mustCheckout(t, err)
		conn.SetMaxOpenConns(1)
		t.Cleanup(func() { conn.Close() })
		return db
	}
	db := open()
	model.DB = db
	model.LOG_DB = db
	mustCheckout(t, db.AutoMigrate(&model.Log{}))
	mustCheckout(t, db.AutoMigrate(&model.TopupOrder{}, &model.NodeRefundEvent{}, &model.NodePackageGrant{}, &model.UserBalanceLot{}, &model.UserBalanceLotTransaction{}, &model.UserNotificationEvent{},
		&model.User{}, &model.GroupCatalog{}, &model.GroupModel{}, &model.TopupPlan{}, &model.TopupPlanVisibleUser{}, &model.BillingCurrency{},
		&model.ServicePackage{}, &model.ServicePackageVisibleUser{}, &model.UserPackageSubscription{}, &model.UserPackageUsageCounter{}, &model.GroupQuotaCounter{}, &model.UserQuotaCounter{}, &model.EntitlementConcurrencyCounter{}))
	mustCheckout(t, db.Create(&model.GroupCatalog{Id: "g", Name: "test", Enabled: true}).Error)
	mustCheckout(t, db.Create(&model.BillingCurrency{Code: "CNY", ChargeRate: 100, Status: model.BillingCurrencyStatusEnabled}).Error)
	mustCheckout(t, db.Create(&model.TopupPlan{Id: "plan", Name: "Sample", Amount: 1, AmountCurrency: "CNY", QuotaAmount: 1, QuotaCurrency: "CNY", GroupID: "g", Enabled: true, PublicVisible: true}).Error)
	mustCheckout(t, db.Create(&model.ServicePackage{Id: "package", Name: "Demo", SalePrice: 1, SaleCurrency: "CNY", DailyQuotaLimit: 1000, DurationDays: 30, GroupID: "g", Enabled: true}).Error)
	return &checkoutFixture{t, db, open(), api, f.URL}
}

func (f *checkoutFixture) control(mode, id string) checkoutEvidence {
	return f.controlAt(mode, id, "")
}

func (f *checkoutFixture) controlAt(mode, id, updatedAt string) checkoutEvidence {
	f.t.Helper()
	body, _ := json.Marshal(map[string]string{"mode": mode, "id": id, "updatedAt": updatedAt})
	resp, err := (&http.Client{Timeout: 15 * time.Second}).Post(f.url+"/control", "application/json", bytes.NewReader(body))
	mustCheckout(f.t, err)
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		payload, _ := io.ReadAll(resp.Body)
		f.t.Fatalf("Node control returned HTTP %d: %s", resp.StatusCode, payload)
	}
	var evidence checkoutEvidence
	mustCheckout(f.t, json.NewDecoder(resp.Body).Decode(&evidence))
	return evidence
}

func (f *checkoutFixture) order(buyer string) model.TopupOrder {
	f.t.Helper()
	var o model.TopupOrder
	mustCheckout(f.t, f.db.Where("user_id = ?", buyer).Order("rowid desc").First(&o).Error)
	return o
}

func (f *checkoutFixture) create(buyer, client string) model.TopupOrder {
	f.t.Helper()
	body := fmt.Sprintf(`{"business_type":"balance_topup","plan_id":"plan","client_type":%q,"return_url":"https://router.example/pay"}`, client)
	if client == "package" {
		mustCheckout(f.t, f.db.Create(&model.User{Id: buyer, Username: buyer, Status: model.UserStatusEnabled}).Error)
		body = `{"business_type":"package_purchase","package_id":"package","client_type":"pc"}`
	}
	if client == "renew" {
		body = `{"business_type":"package_purchase","operation_type":"renew","package_id":"package","client_type":"pc"}`
	}
	request := httptest.NewRequest("POST", "/orders", strings.NewReader(body))
	request.Header.Set("Buyer", buyer)
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	f.api.ServeHTTP(recorder, request)
	var result struct {
		Success bool
		Message string
		Data    struct{ Id, Status string }
	}
	mustCheckout(f.t, json.Unmarshal(recorder.Body.Bytes(), &result))
	if !result.Success {
		f.t.Fatal("checkout failed", result.Message)
	}
	o := f.order(buyer)
	if result.Data.Id != o.Id || result.Data.Status != o.Status {
		f.t.Fatal("response diverged from saved order")
	}
	return o
}

func (f *checkoutFixture) credits(o model.TopupOrder, want int64) {
	f.t.Helper()
	for _, table := range []any{&model.UserBalanceLot{}, &model.UserBalanceLotTransaction{}} {
		var count int64
		mustCheckout(f.t, f.db.Model(table).Where("user_id = ? AND source_id = ?", o.UserID, o.Id).Count(&count).Error)
		if count != want {
			f.t.Fatalf("%T count=%d want=%d", table, count, want)
		}
	}
}

func TestCashierAudit(t *testing.T) {
	f := newCheckoutFixture(t)
	f.api.GET("/audit", flow.GetFulfillmentAudit)
	start := time.Now().Unix() - 60
	mustCheckout(t, f.db.AutoMigrate(&model.NodeAuditState{}, &model.NodeAuditIssue{}, &model.NodeMerchantRecord{}, &model.NodeGatewayAuditCheckpoint{}, &model.NodeMerchantAuditIssue{}))
	mustCheckout(t, f.db.Create(&model.NodeAuditState{ID: 1, EnabledAt: start, Through: start}).Error)
	for _, buyer := range []string{"balance", "package"} {
		client := "pc"
		if buyer == "package" {
			client = "package"
		}
		o := f.create(buyer, client)
		f.control("pay", o.Id)
		f.control("deliver", o.Id)
		if f.order(buyer).Status != "fulfilled" {
			t.Fatal("payment not fulfilled")
		}
	}
	balance, pkg := f.order("balance"), f.order("package")
	midnight := (time.Now().Unix()+28800)/86400*86400 - 28800
	audit := func(day int64, status string, want int) {
		t.Helper()
		mustCheckout(t, model.RunNodeFulfillmentAudit(f.second, midnight+day*86400+600))
		rec := httptest.NewRecorder()
		f.api.ServeHTTP(rec, httptest.NewRequest("GET", "/audit?page_size=20&status="+status, nil))
		var report struct {
			Success bool
			Data    struct {
				Items   []model.NodeAuditIssue
				Total   int
				Summary model.NodeAuditState
			}
		}
		mustCheckout(t, json.Unmarshal(rec.Body.Bytes(), &report))
		if !report.Success || report.Data.Total != want || len(report.Data.Items) != want || report.Data.Summary.Orders != 2 {
			t.Fatalf("day %d audit=%+v", day, report)
		}
		if want == 2 {
			reasons := map[string]string{}
			for _, issue := range report.Data.Items {
				reasons[issue.OrderID] = issue.Reason
			}
			if reasons[balance.Id] != "credit_count" || reasons[pkg.Id] != "package_grant" {
				t.Fatal(reasons)
			}
		}
	}
	audit(1, "open", 0)
	var credit model.UserBalanceLotTransaction
	mustCheckout(t, f.db.Where("source_id=?", balance.Id).First(&credit).Error)
	mustCheckout(t, f.db.Delete(&credit).Error)
	mustCheckout(t, f.db.Model(&model.NodePackageGrant{}).Where("order_id=?", pkg.Id).Update("user_id", "wrong").Error)
	mustCheckout(t, f.db.Model(&model.TopupOrder{}).Where("id IN ?", []string{pkg.Id, balance.Id}).UpdateColumn("updated_at", midnight+86401).Error)
	before := f.order("balance")
	audit(2, "open", 2)
	audit(3, "open", 2)
	if !reflect.DeepEqual(f.order("balance"), before) {
		t.Fatal("audit mutated order")
	}
	mustCheckout(t, f.db.Create(&credit).Error)
	mustCheckout(t, f.db.Model(&model.NodePackageGrant{}).Where("order_id=?", pkg.Id).Update("user_id", pkg.UserID).Error)
	audit(4, "open", 0)
	audit(4, "resolved", 2)
	f.credits(balance, 1)
}

func TestCashierGatewayAudit(t *testing.T) {
	f := newCheckoutFixture(t)
	mustCheckout(t, f.db.AutoMigrate(&model.NodeAuditState{}, &model.NodeAuditIssue{}, &model.NodeMerchantRecord{}, &model.NodeGatewayAuditCheckpoint{}, &model.NodeMerchantAuditIssue{}))
	start := time.Now().Unix() - 3600
	mustCheckout(t, f.db.Create(&model.NodeAuditState{ID: 1, EnabledAt: start, Through: start}).Error)
	for _, kind := range []string{"transaction", "refund"} {
		mustCheckout(t, f.db.Create(&model.NodeGatewayAuditCheckpoint{ID: kind, EnabledAt: start, Through: start}).Error)
	}

	order := f.create("audit-mismatch", "pc")
	f.control("pay", order.Id)
	backdated := time.Now().UTC().Add(-10 * time.Minute).Format(time.RFC3339Nano)
	backdatedUnix := time.Now().Unix() - 600
	backdateResult := f.controlAt("auditBackdate", order.Id, backdated)
	if backdateResult.Trade != order.ProviderOrderID {
		t.Fatalf("Node backdate trade=%q, Router trade=%q", backdateResult.Trade, order.ProviderOrderID)
	}
	// This real Node merchant transaction has no corresponding Router order.
	f.controlAt("auditNodeOnly", "", backdated)
	f.controlAt("auditNodeOnlyRefund", "", backdated)
	f.controlAt("auditAlternate", "", backdated)
	refundControl := f.controlAt("auditMatchingRefund", order.Id, backdated)
	f.controlAt("auditBatch", "", backdated)
	listCheck := f.controlAt("auditListCheck", "", "")
	if !listCheck.AuditMatch {
		t.Fatalf("Node merchant listing omitted the Router trade among %d of %d merchant rows", listCheck.AuditCount, listCheck.MerchantRows)
	}
	mustCheckout(t, f.db.Model(&model.TopupOrder{}).Where("id=?", order.Id).Updates(map[string]any{
		"status": model.TopupOrderStatusPending, "amount": 2, "created_at": backdatedUnix,
	}).Error)
	mustCheckout(t, f.db.Create(&model.NodeRefundEvent{
		MerchantID: config.TopUpNodeMerchantID, RefundNo: refundControl.AuditRefund,
		TradeNo: "conflicting-trade", AmountMinor: 999, State: "verified", Gateway: model.NodePaymentProviderName(),
		CreatedAt: backdatedUnix, UpdatedAt: backdatedUnix,
	}).Error)

	routerOrder := f.create("audit-router-only", "pc")
	f.control("auditDelete", routerOrder.Id)
	mustCheckout(t, f.db.Model(&model.TopupOrder{}).Where("id=?", routerOrder.Id).Updates(map[string]any{
		"created_at": backdatedUnix, "updated_at": backdatedUnix,
	}).Error)

	beforeReadOnlyAudit := f.order("audit-mismatch")
	f.control("auditPageFailure", "")
	now := time.Now().Unix()
	if err := model.RunNodeGatewayAudit(f.second, now); err == nil {
		t.Fatal("expected transaction pagination to fail")
	}
	var transactions, refunds model.NodeGatewayAuditCheckpoint
	mustCheckout(t, f.db.First(&transactions, "id=?", "transaction").Error)
	mustCheckout(t, f.db.First(&refunds, "id=?", "refund").Error)
	if transactions.Through != start || transactions.FailedAt != now || refunds.Through <= start || refunds.FailedAt != 0 {
		t.Fatalf("failed transaction scan changed independent checkpoints: tx=%+v refund=%+v", transactions, refunds)
	}
	if err := model.RunNodeGatewayAudit(f.second, now+60); err != nil {
		t.Fatal(err)
	}
	var savedCount int64
	mustCheckout(t, f.db.Model(&model.NodeMerchantRecord{}).Where("resource_type=?", "transaction").Count(&savedCount).Error)
	var snapshot model.NodeMerchantRecord
	mustCheckout(t, f.db.Where("resource_type=? AND record_id=?", "transaction", order.ProviderOrderID).Take(&snapshot).Error)
	var mismatch model.NodeMerchantAuditIssue
	mustCheckout(t, f.db.Where("resource_type=? AND record_id=? AND reason=?", "transaction", order.ProviderOrderID, "transaction_status").Take(&mismatch).Error)
	var amountMismatch model.NodeMerchantAuditIssue
	mustCheckout(t, f.db.Where("resource_type=? AND record_id=? AND reason=?", "transaction", order.ProviderOrderID, "transaction_amount").Take(&amountMismatch).Error)
	var nodeOnly model.NodeMerchantAuditIssue
	mustCheckout(t, f.db.Where("reason=?", "node_only_transaction").Take(&nodeOnly).Error)
	var refundOnly model.NodeMerchantAuditIssue
	mustCheckout(t, f.db.Where("reason=?", "node_refund_without_router_event").Take(&refundOnly).Error)
	var routerIssue model.NodeMerchantAuditIssue
	mustCheckout(t, f.db.Where("order_id=? AND reason=?", routerOrder.Id, "router_transaction_missing_node").Take(&routerIssue).Error)
	var refundTradeMismatch model.NodeMerchantAuditIssue
	mustCheckout(t, f.db.Where("record_id=? AND reason=?", refundControl.AuditRefund, "refund_trade_number").Take(&refundTradeMismatch).Error)
	var refundAmountMismatch model.NodeMerchantAuditIssue
	mustCheckout(t, f.db.Where("record_id=? AND reason=?", refundControl.AuditRefund, "refund_amount").Take(&refundAmountMismatch).Error)
	if mismatch.ResolvedAt != 0 || amountMismatch.ResolvedAt != 0 || nodeOnly.ResolvedAt != 0 || refundOnly.ResolvedAt != 0 || routerIssue.ResolvedAt != 0 || refundTradeMismatch.ResolvedAt != 0 || refundAmountMismatch.ResolvedAt != 0 {
		t.Fatal("audit did not preserve open discrepancies")
	}
	afterReadOnlyAudit := f.order("audit-mismatch")
	if beforeReadOnlyAudit.Status != afterReadOnlyAudit.Status || beforeReadOnlyAudit.Amount != afterReadOnlyAudit.Amount || beforeReadOnlyAudit.NodeRefundedMinor != afterReadOnlyAudit.NodeRefundedMinor {
		t.Fatal("merchant reconciliation changed payment order state")
	}
	mustCheckout(t, f.db.Model(&model.TopupOrder{}).Where("id=?", order.Id).UpdateColumns(map[string]any{
		"status": model.TopupOrderStatusPaid, "amount": 1, "node_refunded_minor": 25, "node_refund_state": "refund_partial", "updated_at": now - 480,
	}).Error)
	mustCheckout(t, f.db.Model(&model.NodeRefundEvent{}).Where("merchant_id=? AND refund_no=?", config.TopUpNodeMerchantID, refundControl.AuditRefund).UpdateColumns(map[string]any{
		"trade_no": order.ProviderOrderID, "amount_minor": 25, "updated_at": now - 480,
	}).Error)
	if err := model.RunNodeGatewayAudit(f.second, now+120); err != nil {
		t.Fatal(err)
	}
	mustCheckout(t, f.db.First(&refundTradeMismatch, "record_id=? AND reason=?", refundControl.AuditRefund, "refund_trade_number").Error)
	mustCheckout(t, f.db.First(&refundAmountMismatch, "record_id=? AND reason=?", refundControl.AuditRefund, "refund_amount").Error)
	if refundTradeMismatch.ResolvedAt == 0 || refundAmountMismatch.ResolvedAt == 0 {
		t.Fatal("corrected refund evidence was not marked resolved")
	}
	mustCheckout(t, f.db.First(&mismatch, "resource_type=? AND record_id=? AND reason=?", "transaction", order.ProviderOrderID, "transaction_status").Error)
	mustCheckout(t, f.db.First(&amountMismatch, "resource_type=? AND record_id=? AND reason=?", "transaction", order.ProviderOrderID, "transaction_amount").Error)
	if mismatch.ResolvedAt == 0 || amountMismatch.ResolvedAt == 0 {
		currentOrder := f.order("audit-mismatch")
		t.Fatalf("corrected payment evidence was not marked resolved: status=%s amount=%v refunded=%d state=%s mismatch=%+v amountMismatch=%+v", currentOrder.Status, currentOrder.Amount, currentOrder.NodeRefundedMinor, currentOrder.NodeRefundState, mismatch, amountMismatch)
	}
	f.api.GET("/audit", flow.GetFulfillmentAudit)
	var auditReport struct {
		Success bool
		Data    struct {
			Open         int
			Total        int
			Items        []model.NodeAuditIssueView
			MerchantAudit map[string]model.NodeGatewayAuditCheckpoint `json:"merchant_audit"`
		}
	}
	response := httptest.NewRecorder()
	f.api.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/audit?status=open&page_size=100", nil))
	mustCheckout(t, json.Unmarshal(response.Body.Bytes(), &auditReport))
	if !auditReport.Success || auditReport.Data.Open < 100 {
		t.Fatalf("admin payment audit did not include merchant differences: %+v", auditReport.Data)
	}
	if auditReport.Data.MerchantAudit["transaction"].CheckedAt == 0 || auditReport.Data.MerchantAudit["refund"].CheckedAt == 0 {
		t.Fatalf("admin payment audit omitted independent merchant scan status: %+v", auditReport.Data.MerchantAudit)
	}
	foundNodeOnly := false
	pages := (auditReport.Data.Total + 99) / 100
	for page := 1; page <= pages && !foundNodeOnly; page++ {
		response = httptest.NewRecorder()
		f.api.ServeHTTP(response, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/audit?status=open&page_size=100&page=%d", page), nil))
		mustCheckout(t, json.Unmarshal(response.Body.Bytes(), &auditReport))
		for _, issue := range auditReport.Data.Items {
			if issue.Reason == "node_only_transaction" {
				foundNodeOnly = issue.ResourceType == "transaction" && issue.OrderID == "" && issue.RecordID != ""
			}
		}
	}
	if !foundNodeOnly {
		t.Fatal("admin audit did not expose a Node-only transaction identifier")
	}
	var duplicateCount int64
	mustCheckout(t, f.db.Model(&model.NodeMerchantAuditIssue{}).Where("record_id=? AND reason=?", nodeOnly.RecordID, nodeOnly.Reason).Count(&duplicateCount).Error)
	if duplicateCount != 1 {
		t.Fatalf("overlap scan created %d duplicate discrepancies", duplicateCount)
	}
	checkpoints, _, err := model.NodeGatewayAuditSummary(f.db)
	mustCheckout(t, err)
	for _, checkpoint := range checkpoints {
		if checkpoint.Through <= start || checkpoint.FailedAt != 0 {
			t.Fatalf("checkpoint did not finish: %+v", checkpoint)
		}
	}
}

func TestCashierRenew(t *testing.T) {
	f := newCheckoutFixture(t)
	purchase := f.create("buyer", "package")
	f.control("pay", purchase.Id)
	f.control("deliver", purchase.Id)
	var sub model.UserPackageSubscription
	mustCheckout(t, f.db.Where("user_id = ?", purchase.UserID).First(&sub).Error)
	before := sub.ExpiresAt
	for i := 1; i <= 2; i++ {
		o := f.create("buyer", "renew")
		if f.create("buyer", "renew").Id != o.Id || f.control("", o.Id).Creates != i+1 {
			t.Fatal("duplicate renewal checkout")
		}
		f.control("pay", o.Id)
		f.control("deliver", o.Id)
		if _, changed, err := model.FulfillTopupOrderWithDB(f.second, o.Id); err != nil || changed {
			t.Fatalf("replayed fulfillment changed=%v err=%v", changed, err)
		}
		mustCheckout(t, f.db.First(&sub).Error)
		if f.order("buyer").Status != "fulfilled" || sub.ExpiresAt != before+int64(i)*30*86400 {
			t.Fatal("renewal did not extend the original subscription exactly once")
		}
	}
}

func TestCashierResume(t *testing.T) {
	f := newCheckoutFixture(t)
	for i, client := range []string{"pc", "mobile"} {
		f.control("drop", "")
		o := f.create(client, client)
		if o.Status != "created" || o.ProviderOrderID != "" || o.RedirectURL != "" {
			t.Fatal("lost response closed order")
		}
		f.credits(o, 0)
		f.control("", o.Id)
		other, err := model.CreateTopupOrderWithDB(f.second, client, "tester", model.CreateTopupOrderInput{BusinessType: "balance_topup", PlanID: "plan", ClientType: "pc"})
		mustCheckout(t, err)
		if other.Id != o.Id || other.Status != "pending" || other.RedirectURL == "" {
			t.Fatal("did not resume original checkout")
		}
		state := f.control("", o.Id)
		a, b := state.Requests[i*2], state.Requests[i*2+1]
		if state.Count != i+1 || state.Creates != i+1 || a.Nonce == b.Nonce || !reflect.DeepEqual(a.Body, b.Body) || a.Body["clientType"] != []string{"native", "h5"}[i] || (i == 1 && a.Body["returnUrl"] != "https://router.example/pay") {
			t.Fatal("checkout snapshot or idempotency violated")
		}
	}
	// Two independent database connections compete for one user purchase.
	start := make(chan struct{})
	type checkoutResult struct {
		o   model.TopupOrder
		err error
	}
	responses := make(chan checkoutResult, 2)
	for _, db := range []*gorm.DB{f.db, f.second} {
		go func() {
			<-start
			o, err := model.CreateTopupOrderWithDB(db, "pair", "tester", model.CreateTopupOrderInput{BusinessType: "balance_topup", PlanID: "plan", ClientType: "pc"})
			responses <- checkoutResult{o, err}
		}()
	}
	close(start)
	a, b := <-responses, <-responses
	mustCheckout(t, a.err)
	mustCheckout(t, b.err)
	if a.o.Id != b.o.Id || f.control("", a.o.Id).Creates != 3 {
		t.Fatal("concurrent submission created a duplicate")
	}
	f.control("timeout", "")
	o := f.create("timeout", "pc")
	retry, err := model.RefreshTopupOrderStatusWithDB(f.second, o.Id, o.UserID)
	mustCheckout(t, err)
	if retry.Status != "created" || retry.ProviderOrderID == "" || retry.RedirectURL != "" {
		t.Fatal("missing creating trade")
	}
	f.control("pay", retry.Id)
	mustCheckout(t, f.db.Model(&retry).UpdateColumn("node_check_until", time.Now().Unix()-1).Error)
	paid, err := model.RefreshTopupOrderStatusWithDB(f.db, o.Id, o.UserID)
	mustCheckout(t, err)
	if paid.Status != "fulfilled" || paid.RedirectURL != "" {
		t.Fatal("payment without URL not fulfilled")
	}
	f.credits(paid, 1)
}

func TestCashierCheck(t *testing.T) {
	f := newCheckoutFixture(t)
	a := f.create("first", "pc")
	b := f.create("second", "pc")
	start := make(chan struct{})
	done := make(chan error, 2)
	go func() {
		<-start
		_, err := model.RefreshTopupOrderStatusWithDB(f.db, a.Id, a.UserID)
		done <- err
	}()
	go func() {
		<-start
		_, err := model.ReconcileTopupOrderWithDB(f.second, a.Id, a.UserID)
		done <- err
	}()
	close(start)
	mustCheckout(t, <-done)
	mustCheckout(t, <-done)
	_, err := model.RefreshTopupOrderStatusWithDB(f.second, a.Id, a.UserID)
	mustCheckout(t, err)
	if f.control("", a.Id).Queries != 1 {
		t.Fatal("duplicate query during cooldown")
	}
	_, err = model.RefreshTopupOrderStatusWithDB(f.db, b.Id, b.UserID)
	mustCheckout(t, err)
	mustCheckout(t, f.db.Model(&a).UpdateColumns(map[string]any{"node_check_until": time.Now().Unix() - 1, "node_next_check_at": 0}).Error)
	_, err = model.ReconcileTopupOrderWithDB(f.second, a.Id, a.UserID)
	mustCheckout(t, err)
	if s := f.control("", a.Id); s.Queries != 3 || s.ProviderQueries > s.Queries {
		t.Fatal("independent query or lease takeover failed", s.Queries, s.ProviderQueries)
	}
	f.control("pay", a.Id)
	f.control("deliver", a.Id)
	f.credits(a, 1)
	if f.order("first").Status != "fulfilled" {
		t.Fatal("cooldown blocked callback")
	}
}

func TestCashierRefund(t *testing.T) {
	f := newCheckoutFixture(t)
	before := f.create("before", "pc")
	f.control("pay", before.Id)
	mustCheckout(t, f.db.Exec("CREATE TRIGGER reject_event BEFORE INSERT ON node_refund_events BEGIN SELECT RAISE(ABORT,'failure'); END").Error)
	f.control("refundWriteFailure", before.Id)
	mustCheckout(t, f.db.Exec("DROP TRIGGER reject_event").Error)
	f.control("repeatRefund", before.Id)
	f.control("repeatRefund", before.Id)
	if f.order("before").NodeRefundState != "refund_verifying" {
		t.Fatal("refund did not pause fulfillment")
	}
	f.control("refundOffline", before.Id)
	if model.ReconcileNodeRefundsWithDB(f.db, 20) == nil {
		t.Fatal("expected refund query failure")
	}
	mustCheckout(t, f.db.Model(&model.NodeRefundEvent{}).Where("trade_no=?", before.ProviderOrderID).UpdateColumn("next_check_at", 0).Error)
	f.control("deliver", before.Id)
	mustCheckout(t, model.ReconcileNodeRefundsWithDB(f.second, 20))
	if got := f.order("before"); got.NodeRefundedMinor != 40 || got.NodeRefundState != "refund_partial" {
		t.Fatal("incorrect partial refund", got.NodeRefundedMinor, got.NodeRefundState)
	}
	f.control("refund:60", before.Id)
	mustCheckout(t, model.ReconcileNodeRefundsWithDB(f.db, 20))
	f.control("repeatRefund", before.Id)
	if got := f.order("before"); got.NodeRefundedMinor != 100 || got.NodeRefundState != "refund_full" {
		t.Fatal("incorrect full refund", got.NodeRefundedMinor, got.NodeRefundState)
	}
	if _, _, err := model.FulfillTopupOrderWithDB(f.db, before.Id); err == nil {
		t.Fatal("manual fulfillment after refund")
	}
	f.credits(before, 0)
	f.control("", "")
	after := f.create("after", "package")
	f.control("pay", after.Id)
	f.control("deliver", after.Id)
	f.control("refund:100", after.Id)
	mustCheckout(t, model.ReconcileNodeRefundsWithDB(f.second, 20))
	var count int64
	mustCheckout(t, f.db.Model(&model.UserPackageSubscription{}).Where("user_id=?", "after").Count(&count).Error)
	if got := f.order("after"); got.Status != "fulfilled" || got.NodeRefundedMinor != 100 || count != 1 {
		t.Fatal("refund changed fulfilled package", got.Status, got.NodeRefundedMinor, count)
	}
	f.control("drop", "")
	early := f.create("earlyRefund", "pc")
	f.control("pay", early.Id)
	f.control("refund:50", early.Id)
	f.control("deliver", early.Id)
	mustCheckout(t, model.ReconcileNodeRefundsWithDB(f.second, 20))
	if got := f.order("earlyRefund"); got.NodeRefundedMinor != 50 || got.ProviderOrderID == "" {
		t.Fatal("early refund lost", got.NodeRefundedMinor)
	}
	f.credits(early, 0)
	retry := f.create("failedRefund", "pc")
	f.control("pay", retry.Id)
	f.control("refundProcessing", retry.Id)
	if _, err := model.RefreshTopupOrderStatusWithDB(f.second, retry.Id, retry.UserID); model.TopupErrorCode(err) != model.TopupErrorPaymentRefundPending {
		t.Fatal("expected pending refund", err)
	}
	f.credits(retry, 0)
	f.control("refundFailed", retry.Id)
	mustCheckout(t, f.db.Model(&retry).UpdateColumn("node_check_until", time.Now().Unix()-1).Error)
	confirmed, err := model.RefreshTopupOrderStatusWithDB(f.db, retry.Id, retry.UserID)
	mustCheckout(t, err)
	if confirmed.Status != "fulfilled" {
		t.Fatal("failed refund did not unblock verified payment")
	}
	f.credits(retry, 1)
}

func TestCashierEarly(t *testing.T) {
	f := newCheckoutFixture(t)
	f.control("early", "")
	o := f.create("early", "pc")
	if o.Status != "fulfilled" || o.ProviderOrderID == "" || o.NodeUpstreamID == "" || o.RedirectURL != "" {
		t.Fatal("late create response changed a confirmed payment")
	}
	f.credits(o, 1)
	if f.control("", o.Id).Delivered != 1 {
		t.Fatal("early callback not acknowledged")
	}
	f.control("drop", "")
	missing := f.create("already-paid", "pc")
	f.control("pay", missing.Id)
	recovered, err := model.RefreshTopupOrderStatusWithDB(f.db, missing.Id, missing.UserID)
	mustCheckout(t, err)
	if recovered.Status != "fulfilled" || recovered.PaymentLink() != "" {
		t.Fatal("replayed paid result should not require checkout")
	}
	f.credits(recovered, 1)
	f.control("deliver", missing.Id)
	o = f.create("retry", "pc")
	f.control("pay", o.Id)
	mustCheckout(t, f.db.Exec("CREATE TRIGGER interrupt_credit BEFORE INSERT ON user_balance_lots BEGIN SELECT RAISE(ABORT,'simulated credit failure'); END").Error)
	if _, err = model.RefreshTopupOrderStatusWithDB(f.second, o.Id, o.UserID); err == nil || f.order(o.UserID).Status != "paid" {
		t.Fatal("lost paid state on failed fulfillment")
	}
	f.credits(o, 0)
	mustCheckout(t, f.db.Exec("DROP TRIGGER interrupt_credit").Error)
	f.control("deliver", o.Id)
	f.credits(o, 1)
	p := f.create("package", "package")
	f.control("midnight", p.Id)
	paid, err := model.RefreshTopupOrderStatusWithDB(f.second, p.Id, p.UserID)
	mustCheckout(t, err)
	f.control("deliver", p.Id)
	row := f.order(p.UserID)
	if row.Status != "fulfilled" || row.PaidAt != time.Date(2026, 1, 1, 15, 59, 59, 0, time.UTC).Unix() || row.RedeemedAt <= row.PaidAt || paid.RedeemedAt != row.RedeemedAt {
		t.Fatal("invalid cross-day timestamps", row.Status, row.PaidAt, row.RedeemedAt)
	}
	var count int64
	mustCheckout(t, f.db.Model(&model.UserPackageSubscription{}).Where("user_id = ?", p.UserID).Count(&count).Error)
	if count != 1 {
		t.Fatal("subscription count", count)
	}
}

func TestCashierConflict(t *testing.T) {
	f := newCheckoutFixture(t)
	owner := f.create("owner", "pc")
	f.control("invalidSignature", owner.Id)
	f.control("otherMerchant", owner.Id)
	f.credits(owner, 0)
	for i, mode := range []string{"wrong:amountMinor", "reusedTrade"} {
		buyer := fmt.Sprint("tampered", i)
		f.control(mode, "")
		_, err := model.CreateTopupOrderWithDB(f.db, buyer, "tester", model.CreateTopupOrderInput{BusinessType: "balance_topup", PlanID: "plan"})
		failed := f.order(buyer)
		if err == nil || failed.ProviderOrderID != "" || failed.PaymentLink() != "" || failed.StatusMessage != "payment_evidence_review" {
			t.Fatal("accepted wrong creation evidence", mode)
		}
		f.credits(failed, 0)
	}
	f.control("", "")
	wrongClose := f.create("wrongClose", "pc")
	f.control("wrongClose", wrongClose.Id)
	if _, err := model.CancelTopupOrderWithDB(f.db, wrongClose.Id, wrongClose.UserID); err == nil || f.order("wrongClose").Status == "canceled" {
		t.Fatal("accepted wrong cancel evidence")
	}
	for _, field := range []string{"externalOrderId", "merchantId", "tradeNo", "amountMinor", "currency"} {
		f.control("", "")
		o := f.create(field, "pc")
		f.control("wrong:"+field, o.Id)
		if _, err := model.RefreshTopupOrderStatusWithDB(f.db, o.Id, o.UserID); err == nil {
			t.Fatal("accepted wrong", field)
		}
		current := f.order(field)
		if current.ProviderOrderID != o.ProviderOrderID || current.RedirectURL != "" || current.Status != "pending" {
			t.Fatal("mismatch changed transaction")
		}
		f.credits(o, 0)
	}
	f.control("drop", "")
	mismatch := f.create("mismatch", "pc")
	f.control("conflict", mismatch.Id)
	if _, err := model.RefreshTopupOrderStatusWithDB(f.db, mismatch.Id, mismatch.UserID); err == nil || f.order(mismatch.UserID).ProviderOrderID != "" {
		t.Fatal("accepted conflicting request")
	}
	f.control("drop", "")
	o := f.create("other", "pc")
	before := f.control("", o.Id)
	config.TopUpNodeMerchantID = "other"
	if _, err := model.RefreshTopupOrderStatusWithDB(f.db, o.Id, o.UserID); err == nil || len(f.control("", o.Id).Requests) != len(before.Requests) {
		t.Fatal("replayed after merchant switch")
	}
}

func TestCashierCancel(t *testing.T) {
	f := newCheckoutFixture(t)
	f.control("drop", "")
	o := f.create("cancel", "pc")
	canceled, err := model.CancelTopupOrderWithDB(f.db, o.Id, o.UserID)
	mustCheckout(t, err)
	if canceled.Status == "canceled" || !canceled.NodeCancelRequested {
		t.Fatal("cancelled an unverified trade")
	}
	f.control("", o.Id)
	_, err = model.RefreshTopupOrderStatusWithDB(f.second, o.Id, o.UserID)
	mustCheckout(t, err)
	if len(f.control("", o.Id).Requests) != 1 {
		t.Fatal("cancellation created a trade")
	}
	f.control("pay", o.Id)
	f.control("deliver", o.Id)
	f.credits(o, 1)
	lost := f.create("closeLost", "pc")
	f.control("closeLost", lost.Id)
	if _, err := model.CancelTopupOrderWithDB(f.db, lost.Id, lost.UserID); err == nil {
		t.Fatal("acknowledged a lost close response")
	}
	if stored := f.order(lost.UserID); stored.Status != "pending" || stored.PaymentLink() != "" {
		t.Fatal("lost close left a payable link")
	}
	f.control("", lost.Id)
	verified, err := model.RefreshTopupOrderStatusWithDB(f.second, lost.Id, lost.UserID)
	mustCheckout(t, err)
	if verified.Status != "canceled" {
		t.Fatal("failed to reconcile confirmed close")
	}
	race := f.create("race", "pc")
	f.control("paidAtClose", race.Id)
	confirmed, err := model.CancelTopupOrderWithDB(f.second, race.Id, race.UserID)
	mustCheckout(t, err)
	if confirmed.Status != "fulfilled" {
		t.Fatal("cancel hid a payment")
	}
	f.credits(race, 1)
	f.control("drop", "")
	unknown := f.create("unknown", "pc")
	mustCheckout(t, f.db.Model(&unknown).UpdateColumn("created_at", time.Now().Unix()-1000).Error)
	before := f.control("", unknown.Id)
	_, err = model.RefreshTopupOrderStatusWithDB(f.db, unknown.Id, unknown.UserID)
	mustCheckout(t, err)
	if len(f.control("", unknown.Id).Requests) != len(before.Requests) {
		t.Fatal("expired trade recreated")
	}
	expired := f.create("expired", "pc")
	mustCheckout(t, f.db.Model(&expired).UpdateColumn("node_expires_at", time.Now().Unix()-1).Error)
	if f.order("expired").PaymentLink() != "" {
		t.Fatal("expired payment link")
	}
	closed, err := model.CancelTopupOrderWithDB(f.db, expired.Id, expired.UserID)
	mustCheckout(t, err)
	if closed.Status != "canceled" {
		t.Fatal("confirmed close not applied")
	}
	if f.create("expired", "pc").Id == expired.Id {
		t.Fatal("closed order reused")
	}
}
