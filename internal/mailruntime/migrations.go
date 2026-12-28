package mailruntime

import (
	"errors"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
)

func init() {
	core.AppMigrations.Register(migrate1811100000MailSchema, func(app core.App) error {
		return errors.New("Mail schema rollback requires a deliberate backup restore.")
	}, "1811100000_mail_schema.js")
}

func migrate1811100000MailSchema(app core.App) error {
	if err := ensureContactsCollection(app); err != nil {
		return err
	}
	if err := ensureThreadsCollection(app); err != nil {
		return err
	}
	if err := ensureMessagesCollection(app); err != nil {
		return err
	}
	if err := ensureIngestRunsCollection(app); err != nil {
		return err
	}
	if err := ensureIngestTokensCollection(app); err != nil {
		return err
	}
	if err := ensureMailSettingsCollection(app); err != nil {
		return err
	}
	if err := ensureSyncRequestsCollection(app); err != nil {
		return err
	}
	return nil
}

func ensureBaseCollection(app core.App, name string) (*core.Collection, bool, error) {
	col, err := app.FindCollectionByNameOrId(name)
	if err == nil && col != nil {
		return col, false, nil
	}
	return core.NewBaseCollection(name), true, nil
}

func lockRules(col *core.Collection) {
	col.ListRule = nil
	col.ViewRule = nil
	col.CreateRule = nil
	col.UpdateRule = nil
	col.DeleteRule = nil
}

func ensureContactsCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "contacts")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "natural_key", Required: true},
		&core.TextField{Name: "email"},
		&core.TextField{Name: "display_name"},
		&core.TextField{Name: "domain"},
		&core.TextField{Name: "avatar_data", Max: 65536},
		&core.TextField{Name: "notes", Max: 16384},
		&core.NumberField{Name: "thread_count", OnlyInt: true},
		&core.TextField{Name: "first_seen_at"},
		&core.TextField{Name: "last_seen_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_contacts_natural_key", true, "natural_key", "")
	col.AddIndex("idx_contacts_email", false, "email", "")
	col.AddIndex("idx_contacts_domain", false, "domain", "")
	col.AddIndex("idx_contacts_last_seen_at", false, "last_seen_at", "")
	return app.Save(col)
}

func ensureThreadsCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "threads")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "natural_key", Required: true},
		&core.TextField{Name: "thread_key"},
		&core.TextField{Name: "subject", Max: 16384},
		&core.TextField{Name: "snippet", Max: 16384},
		&core.TextField{Name: "participants", Max: 16384},
		&core.TextField{Name: "labels_json", Max: 16384},
		&core.BoolField{Name: "is_archived"},
		&core.BoolField{Name: "is_starred"},
		&core.NumberField{Name: "list_order", OnlyInt: true},
		&core.NumberField{Name: "message_count", OnlyInt: true},
		&core.TextField{Name: "last_message_at"},
		&core.TextField{Name: "gmail_url"},
		&core.TextField{Name: "notes", Max: 16384},
		&core.TextField{Name: "first_seen_at"},
		&core.TextField{Name: "last_seen_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_threads_natural_key", true, "natural_key", "")
	col.AddIndex("idx_threads_thread_key", false, "thread_key", "")
	col.AddIndex("idx_threads_is_archived", false, "is_archived", "")
	col.AddIndex("idx_threads_is_starred", false, "is_starred", "")
	col.AddIndex("idx_threads_list_order", false, "list_order", "")
	col.AddIndex("idx_threads_last_message_at", false, "last_message_at", "")
	return app.Save(col)
}

func ensureMessagesCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "messages")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "natural_key", Required: true},
		&core.TextField{Name: "thread_id", Required: true},
		&core.TextField{Name: "message_uid"},
		&core.TextField{Name: "sender_email"},
		&core.TextField{Name: "sender_name"},
		&core.TextField{Name: "recipients_json", Max: 16384},
		&core.TextField{Name: "body", Max: 131072},
		&core.TextField{Name: "quoted_body", Max: 32768},
		&core.TextField{Name: "attachments_json", Max: 32768},
		&core.TextField{Name: "sent_at"},
		&core.BoolField{Name: "is_from_me"},
		&core.TextField{Name: "source"},
		&core.TextField{Name: "first_seen_at"},
		&core.TextField{Name: "last_seen_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_messages_natural_key", true, "natural_key", "")
	col.AddIndex("idx_messages_thread_id", false, "thread_id", "")
	col.AddIndex("idx_messages_message_uid", false, "message_uid", "")
	col.AddIndex("idx_messages_sender_email", false, "sender_email", "")
	col.AddIndex("idx_messages_sent_at", false, "sent_at", "")
	return app.Save(col)
}

func ensureIngestRunsCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "ingest_runs")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "source"},
		&core.TextField{Name: "surface"},
		&core.NumberField{Name: "items_received", OnlyInt: true},
		&core.NumberField{Name: "items_upserted", OnlyInt: true},
		&core.NumberField{Name: "items_skipped", OnlyInt: true},
		&core.TextField{Name: "page_url"},
		&core.AutodateField{Name: "created", OnCreate: true},
	)
	col.AddIndex("idx_ingest_runs_created", false, "created", "")
	return app.Save(col)
}

func ensureIngestTokensCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "ingest_tokens")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "label"},
		&core.TextField{Name: "token_prefix"},
		&core.TextField{Name: "token_hash", Required: true},
		&core.TextField{Name: "last_used_at"},
		&core.TextField{Name: "revoked_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
	)
	col.AddIndex("idx_ingest_tokens_hash", true, "token_hash", "")
	return app.Save(col)
}

func ensureMailSettingsCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "mail_settings")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "key", Required: true},
		&core.TextField{Name: "value_json", Max: 65536},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_mail_settings_key", true, "key", "")
	return app.Save(col)
}

func ensureSyncRequestsCollection(app core.App) error {
	col, created, err := ensureBaseCollection(app, "sync_requests")
	if err != nil {
		return err
	}
	if !created {
		return nil
	}
	lockRules(col)
	col.Fields.Add(
		&core.TextField{Name: "natural_key", Required: true},
		&core.TextField{Name: "resource_type"},
		&core.TextField{Name: "resource_id"},
		&core.TextField{Name: "thread_key"},
		&core.TextField{Name: "target_url"},
		&core.TextField{Name: "status"},
		&core.TextField{Name: "requested_at"},
		&core.TextField{Name: "expires_at"},
		&core.TextField{Name: "completed_at"},
		&core.AutodateField{Name: "created", OnCreate: true},
		&core.AutodateField{Name: "updated", OnCreate: true, OnUpdate: true},
	)
	col.AddIndex("idx_sync_requests_natural_key", true, "natural_key", "")
	col.AddIndex("idx_sync_requests_status", false, "status", "")
	col.AddIndex("idx_sync_requests_thread_key", false, "thread_key", "")
	return app.Save(col)
}
