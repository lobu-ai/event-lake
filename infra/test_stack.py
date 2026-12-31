"""Offline contract tests for the CloudFormation template and the Python writer."""

import unittest
from pathlib import Path

import yaml

from s3sink import SCHEMA

TEMPLATE = yaml.safe_load(Path(__file__).with_name("s3-tables.yaml").read_text())
RESOURCES = TEMPLATE["Resources"]
OUTPUTS = {k: v["Value"] for k, v in TEMPLATE["Outputs"].items()}
TABLE = {"Fn::GetAtt": ["Events", "TableARN"]}
BUCKET = {"Fn::GetAtt": ["EventBucket", "TableBucketARN"]}


class EventLakeStack(unittest.TestCase):
    def test_writer_schema(self):
        table = RESOURCES["Events"]["Properties"]
        self.assertEqual(table["OpenTableFormat"], "ICEBERG")
        fields = table["IcebergMetadata"]["IcebergSchema"]["SchemaFieldList"]
        self.assertEqual(
            fields,
            [
                {"Id": i, "Name": key, "Type": kind, "Required": False}
                for i, (key, kind) in enumerate(SCHEMA.items(), 1)
            ],
        )

    def test_reader_and_writer_address_one_table(self):
        table = RESOURCES["Events"]["Properties"]
        namespace = RESOURCES["EventNamespace"]["Properties"]
        self.assertEqual(OUTPUTS["TableArn"], TABLE)
        self.assertEqual(OUTPUTS["TableBucketArn"], BUCKET)
        self.assertEqual(namespace["TableBucketARN"], BUCKET)
        self.assertEqual(table["TableBucketARN"], BUCKET)
        self.assertEqual(RESOURCES["Events"]["DependsOn"], "EventNamespace")
        self.assertEqual(namespace["Namespace"], table["Namespace"])
        self.assertEqual(OUTPUTS["Namespace"], table["Namespace"])
        self.assertEqual(OUTPUTS["TableName"], table["TableName"])

    def test_stack_delete_and_replace_preserve_data(self):
        for name in ("EventBucket", "EventNamespace", "Events"):
            resource = RESOURCES[name]
            self.assertIn(
                resource["DeletionPolicy"], ("Retain", "RetainExceptOnCreate")
            )
            self.assertEqual(resource["UpdateReplacePolicy"], "Retain")

    def test_policies_are_opt_in_and_role_specific(self):
        for role in ("Writer", "Reader"):
            name = f"{role}RoleName"
            props = RESOURCES[f"{role}Policy"]["Properties"]
            self.assertEqual(TEMPLATE["Parameters"][name]["Default"], "")
            self.assertEqual(
                props["Roles"]["Fn::If"],
                [f"Attach{role}", [{"Ref": name}], {"Ref": "AWS::NoValue"}],
            )
            self.assertEqual(
                TEMPLATE["Conditions"][f"Attach{role}"],
                {"Fn::Not": [{"Fn::Equals": [{"Ref": name}, ""]}]},
            )
            self.assertNotIn("Groups", props)
            self.assertNotIn("Users", props)

    def test_access_is_limited_to_the_project(self):
        for policy, expected in (
            (
                "WriterPolicy",
                {
                    "PutTableData": TABLE,
                    "GetTableData": TABLE,
                    "GetTableMetadataLocation": TABLE,
                    "UpdateTableMetadataLocation": TABLE,
                },
            ),
            (
                "ReaderPolicy",
                {
                    "GetTableBucket": BUCKET,
                    "ListNamespaces": BUCKET,
                    "GetNamespace": BUCKET,
                    "ListTables": BUCKET,
                    "GetTable": TABLE,
                    "GetTableMetadataLocation": TABLE,
                    "GetTableData": TABLE,
                },
            ),
        ):
            doc = RESOURCES[policy]["Properties"]["PolicyDocument"]
            actual = {}
            for rule in doc["Statement"]:
                self.assertEqual(rule["Effect"], "Allow")
                for action in rule["Action"]:
                    self.assertNotIn(action, actual)
                    actual[action] = rule["Resource"]
            self.assertEqual(actual, {f"s3tables:{k}": v for k, v in expected.items()})
