package skills

import (
	"archive/zip"
	"bytes"
	"strings"
	"testing"
)

func TestArchiveFromMarkdownInfersMetadata(t *testing.T) {
	archive, err := archiveFromMarkdown([]byte("# 小说转分镜\n\n把小说段落拆成可拍摄的镜头。\n"), "", "")
	if err != nil {
		t.Fatal(err)
	}
	if archive.Metadata.Name != "小说转分镜" || archive.Metadata.Description != "把小说段落拆成可拍摄的镜头。" {
		t.Fatalf("metadata = %#v", archive.Metadata)
	}
	if string(archive.Files["SKILL.md"]) == "" || archive.ContentHash == "" {
		t.Fatal("archive did not preserve the entry file or compute a hash")
	}
}

func TestArchiveFromZipNormalizesWrapperAndNestedFiles(t *testing.T) {
	data := skillZip(t, map[string]string{
		"director-main/SKILL.md":             "---\nname: AI 导演\ndescription: 导演工作流\nmetadata:\n  version: 2.1\n---\n",
		"director-main/references/camera.md": "# Camera",
		"director-main/scripts/check.js":     "export default true",
	})
	archive, err := archiveFromZip(data, "")
	if err != nil {
		t.Fatal(err)
	}
	if archive.Metadata.Version != "2.1" || len(archive.Files) != 3 {
		t.Fatalf("archive = %#v", archive)
	}
	if string(archive.Files["references/camera.md"]) != "# Camera" {
		t.Fatalf("nested file missing: %#v", archive.Files)
	}
}

func TestArchiveFromZipLimitsMetadataWithoutChangingEntry(t *testing.T) {
	name := "test-director"
	description := strings.Repeat("分镜", 250)
	entry := "---\nname: " + name + "\ndescription: \"" + description + strings.Repeat("长", 84) + "\"\n---\n原文"
	archive, err := archiveFromZip(skillZip(t, map[string]string{
		"repo-main/README.md":      "README",
		"repo-main/skill/SKILL.md": entry,
	}), "")
	if err != nil {
		t.Fatal(err)
	}
	if archive.Metadata.Name != name || archive.Metadata.Description != description {
		t.Fatalf("unexpected metadata: %#v", archive.Metadata)
	}
	if string(archive.Files["SKILL.md"]) != entry {
		t.Fatal("metadata truncation changed SKILL.md")
	}
}

func TestArchiveFromMarkdownLimitsInferredMetadata(t *testing.T) {
	name := strings.Repeat("镜", 80)
	description := strings.Repeat("画", 500)
	for _, extra := range []string{"", "长"} {
		archive, err := archiveFromMarkdown([]byte("# "+name+extra+"\n\n"+description+extra), "", "")
		if err != nil {
			t.Fatal(err)
		}
		if archive.Metadata.Name != name || archive.Metadata.Description != description {
			t.Fatalf("unexpected inferred metadata: %#v", archive.Metadata)
		}
	}
}

func TestArchiveFromZipRejectsTraversalAndMultipleSkills(t *testing.T) {
	for name, files := range map[string]map[string]string{
		"traversal": {"../SKILL.md": "# Bad"},
		"multiple": {
			"one/SKILL.md": "# One\n\nFirst",
			"two/SKILL.md": "# Two\n\nSecond",
		},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := archiveFromZip(skillZip(t, files), ""); err == nil {
				t.Fatal("expected package validation error")
			}
		})
	}
}

func skillZip(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buffer bytes.Buffer
	writer := zip.NewWriter(&buffer)
	for filePath, content := range files {
		entry, err := writer.Create(filePath)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}
