import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { setCurrentUserId } from "~/lib/session";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import { loader } from "./analytics.$courseId.students.$studentId";

/** Calls the loader with a real signed session cookie, or none. */
async function load(
  viewerId: number | null,
  courseId: number,
  studentId: number
) {
  const url = new URL(
    `http://localhost/analytics/${courseId}/students/${studentId}`
  );
  const headers = new Headers();
  if (viewerId !== null) {
    headers.set("Cookie", await setCurrentUserId(new Request(url), viewerId));
  }
  return loader({
    request: new Request(url, { headers }),
    url,
    params: { courseId: String(courseId), studentId: String(studentId) },
  } as Parameters<typeof loader>[0]);
}

function createUser(name: string, role: schema.UserRole) {
  return testDb
    .insert(schema.users)
    .values({ name, email: `${name}@example.com`, role })
    .returning()
    .get();
}

function enroll(userId: number, courseId: number) {
  testDb.insert(schema.enrollments).values({ userId, courseId }).run();
}

describe("student in a course loader", () => {
  let admin: ReturnType<typeof createUser>;
  let otherCourse: { id: number };

  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);

    admin = createUser("admin", schema.UserRole.Admin);
    const otherInstructor = createUser("other", schema.UserRole.Instructor);
    otherCourse = testDb
      .insert(schema.courses)
      .values({
        title: "Other Course",
        slug: "other-course",
        description: "Other",
        salesCopy: "Other",
        instructorId: otherInstructor.id,
        categoryId: base.category.id,
        status: schema.CourseStatus.Published,
      })
      .returning()
      .get();

    enroll(base.user.id, base.course.id);
    enroll(base.user.id, otherCourse.id);
  });

  it("rejects a signed-out visitor with 401", async () => {
    await expect(
      load(null, base.course.id, base.user.id)
    ).rejects.toMatchObject({ init: { status: 401 } });
  });

  it("rejects a student with 403, even for their own record", async () => {
    const classmate = createUser("classmate", schema.UserRole.Student);
    enroll(classmate.id, base.course.id);

    await expect(
      load(base.user.id, base.course.id, base.user.id)
    ).rejects.toMatchObject({ init: { status: 403 } });
    await expect(
      load(base.user.id, base.course.id, classmate.id)
    ).rejects.toMatchObject({ init: { status: 403 } });
  });

  it("allows an administrator into any course", async () => {
    const first = await load(admin.id, base.course.id, base.user.id);
    const second = await load(admin.id, otherCourse.id, base.user.id);

    expect(first.course.title).toBe("Test Course");
    expect(first.student.email).toBe("test@example.com");
    expect(second.course.title).toBe("Other Course");
  });

  it("allows an instructor into a course assigned to them", async () => {
    const result = await load(base.instructor.id, base.course.id, base.user.id);

    expect(result.student.name).toBe("Test User");
  });

  it("rejects an instructor from another instructor's course", async () => {
    await expect(
      load(base.instructor.id, otherCourse.id, base.user.id)
    ).rejects.toMatchObject({ init: { status: 403 } });
  });

  it("rejects a former instructor whose course still names them", async () => {
    testDb
      .update(schema.users)
      .set({ role: schema.UserRole.Student })
      .where(eq(schema.users.id, base.instructor.id))
      .run();

    await expect(
      load(base.instructor.id, base.course.id, base.user.id)
    ).rejects.toMatchObject({ init: { status: 403 } });
  });

  it("returns 404 for a student who is not enrolled in the course", async () => {
    const outsider = createUser("outsider", schema.UserRole.Student);
    enroll(outsider.id, otherCourse.id);

    await expect(
      load(admin.id, base.course.id, outsider.id)
    ).rejects.toMatchObject({ init: { status: 404 } });
    await expect(
      load(base.instructor.id, base.course.id, outsider.id)
    ).rejects.toMatchObject({ init: { status: 404 } });
  });

  it("returns 404 to an administrator for a course that does not exist", async () => {
    await expect(load(admin.id, 9999, base.user.id)).rejects.toMatchObject({
      init: { status: 404 },
    });
  });
});
